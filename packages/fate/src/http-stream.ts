import { isFieldError } from './field-errors.ts';
import { type FateOperationResult, statusFromErrorCode } from './protocol.ts';
import { throwIfAborted } from './read-control.ts';
import { isRecord } from './record.ts';

function parseResult(line: string): FateOperationResult {
  const result = JSON.parse(line) as FateOperationResult;
  if (isRecord(result) && typeof result.id === 'string') {
    // As in a JSON batch, a resolver returning undefined omits the data key.
    if (result.ok === true) {
      return result;
    }
    if (
      result.ok === false &&
      isRecord(result.error) &&
      statusFromErrorCode(result.error.code) &&
      typeof result.error.message === 'string' &&
      (result.fieldErrors === undefined ||
        (Array.isArray(result.fieldErrors) && result.fieldErrors.every(isFieldError)))
    ) {
      return result;
    }
  }
  throw new Error('fate(http): Invalid operation result.');
}

/** Deliver each complete line until the last expected operation settles. */
export async function readResults(
  response: Response,
  signal: AbortSignal | undefined,
  deliver: (result: FateOperationResult) => boolean,
) {
  if (!response.body) {
    throw new Error('fate(http): Missing response body.');
  }
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts: Array<string> = [];
  signal?.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      throwIfAborted(signal);
      const { done, value } = await reader.read();
      if (done) {
        throw new Error('fate(http): Incomplete response stream.');
      }
      // Scan each byte once. A line or a single UTF-8 character can span chunks.
      let start = 0;
      for (let end = value.indexOf(10); end !== -1; end = value.indexOf(10, start)) {
        const tail = decoder.decode(value.subarray(start, end));
        const line = parts.length ? parts.join('') + tail : tail;
        parts.length = 0;
        if (deliver(parseResult(line))) {
          return;
        }
        start = end + 1;
      }
      if (start < value.length) {
        parts.push(decoder.decode(value.subarray(start), { stream: true }));
      }
    }
  } finally {
    signal?.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}
