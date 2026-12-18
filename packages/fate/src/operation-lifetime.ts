import type { RequestDescriptor } from './request-descriptor.ts';

type RetainedOperation = {
  buffered: boolean;
  descriptor: RequestDescriptor;
  refCount: number;
};

export type RetainHandle = Readonly<{
  dispose(): void;
}>;

export default class OperationLifetime {
  /** Changes when the set of retained descriptors changes, including the release buffer. */
  revision = 0;

  private readonly operations = new Map<string, RetainedOperation>();
  private readonly releaseBuffer: Array<string> = [];

  constructor(private readonly releaseBufferSize: number) {}

  retain(descriptor: RequestDescriptor, onDispose?: () => void, buffered = true): RetainHandle {
    let operation = this.operations.get(descriptor.key);
    if (!operation) {
      operation = { buffered, descriptor, refCount: 0 };
      this.operations.set(descriptor.key, operation);
      this.revision++;
    }

    operation.buffered ||= buffered;
    operation.refCount += 1;
    this.removeFromReleaseBuffer(descriptor.key);

    let disposed = false;
    return {
      dispose: () => {
        if (disposed) {
          return;
        }

        disposed = true;
        if (this.release(descriptor.key)) {
          onDispose?.();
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
        this.operations.set(descriptor.key, { buffered: true, descriptor, refCount: 0 });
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
    if (operation.refCount > 0) {
      return false;
    }

    if (!operation.buffered || this.releaseBufferSize <= 0) {
      this.operations.delete(key);
      this.revision++;
      // A projection dropping its pin did not evict a buffered request.
      // Collect it on the next sweep instead of sweeping on every row unmount.
      return this.releaseBufferSize <= 0;
    }

    this.releaseBuffer.push(key);
    let released = false;

    while (this.releaseBuffer.length > this.releaseBufferSize) {
      const releasedKey = this.releaseBuffer.shift();
      if (!releasedKey) {
        continue;
      }

      const releasedOperation = this.operations.get(releasedKey);
      if (releasedOperation && releasedOperation.refCount <= 0) {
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
