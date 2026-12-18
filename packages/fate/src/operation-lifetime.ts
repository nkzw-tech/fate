import type { RequestDescriptor } from './request-descriptor.ts';

type Retention = 'buffered' | 'mounted';

type RetainedOperation = {
  descriptor: RequestDescriptor;
  refCount: number;
  retention: Retention | 'released';
};

export type RetainHandle = Readonly<{
  dispose(): void;
}>;

export default class OperationLifetime {
  /** Changes when the set of retained descriptors changes, including the release buffer. */
  revision = 0;

  private readonly operations = new Map<string, RetainedOperation>();
  private readonly releaseBuffer: Array<string> = [];
  private mountedReleases = 0;

  constructor(
    private readonly releaseBufferSize: number,
    private readonly scheduleGC: () => void,
  ) {}

  retain(descriptor: RequestDescriptor, retention: Retention = 'buffered'): RetainHandle {
    let operation = this.operations.get(descriptor.key);
    if (!operation) {
      operation = { descriptor, refCount: 0, retention };
      this.operations.set(descriptor.key, operation);
      this.revision++;
    } else if (retention === 'buffered') {
      if (operation.retention === 'released') {
        this.removeFromReleaseBuffer(descriptor.key);
      }
      operation.retention = 'buffered';
    }
    operation.refCount += 1;

    let disposed = false;
    return {
      dispose: () => {
        if (disposed) {
          return;
        }

        disposed = true;
        if (this.release(descriptor.key)) {
          this.scheduleGC();
        }
      },
    };
  }

  getDescriptors(): ReadonlyArray<RequestDescriptor> {
    return [...this.operations.values()].map((operation) => operation.descriptor);
  }

  restore(descriptors: ReadonlyArray<RequestDescriptor>) {
    for (const descriptor of descriptors.slice(-Math.max(1, this.releaseBufferSize))) {
      if (!this.operations.has(descriptor.key)) {
        this.operations.set(descriptor.key, { descriptor, refCount: 0, retention: 'released' });
        this.revision++;
        this.releaseBuffer.push(descriptor.key);
      }
    }
  }

  private release(key: string): boolean {
    const operation = this.operations.get(key);
    if (!operation) {
      return false;
    }

    operation.refCount -= 1;
    if (operation.refCount > 0 || operation.retention === 'released') {
      return false;
    }

    if (this.releaseBufferSize <= 0 || operation.retention === 'mounted') {
      this.operations.delete(key);
      this.revision++;
      // Batch transient rows without waiting for an unrelated buffered eviction.
      if (++this.mountedReleases < this.releaseBufferSize) {
        return false;
      }
      this.mountedReleases = 0;
      return true;
    }

    operation.retention = 'released';
    this.releaseBuffer.push(key);
    let released = false;

    while (this.releaseBuffer.length > this.releaseBufferSize) {
      const releasedKey = this.releaseBuffer.shift();
      if (!releasedKey) {
        continue;
      }

      const releasedOperation = this.operations.get(releasedKey);
      if (releasedOperation?.refCount) {
        // Mounted readers can still pin an evicted entry without promoting it.
        releasedOperation.retention = 'mounted';
      } else if (releasedOperation) {
        this.operations.delete(releasedKey);
        this.revision++;
        released = true;
      }
    }

    return released;
  }

  private removeFromReleaseBuffer(key: string) {
    const index = this.releaseBuffer.indexOf(key);
    if (index !== -1) {
      this.releaseBuffer.splice(index, 1);
    }
  }
}
