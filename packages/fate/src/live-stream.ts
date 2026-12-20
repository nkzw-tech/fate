import { createParser } from 'eventsource-parser';
import { errorCodeFromStatus, FateHTTPError } from './protocol.ts';

// Keep the parser off the initial request path. Each stream has its own decoder
// because both a frame and a single UTF-8 character can span multiple chunks.
export async function readLiveStream(
  response: Response,
  signal: AbortSignal,
  ready: (id: string) => void,
  receive: (data: string, id?: string) => void,
) {
  if (
    signal.aborted ||
    response.status !== 200 ||
    !response.body ||
    !/^text\/event-stream\s*(?:;|$)/i.test(response.headers.get('content-type') ?? '')
  ) {
    void response.body?.cancel().catch(() => {});
    throw new FateHTTPError(errorCodeFromStatus(response.status), 'Invalid live stream.', {
      status: response.status,
    });
  }
  const parser = createParser({
    onEvent({ data, event, id }) {
      if (signal.aborted) {
        return;
      }
      if (event === 'ready') {
        ready(data);
      } else if (
        !event ||
        event === 'message' ||
        event === 'next' ||
        event === 'connection' ||
        event === 'error'
      ) {
        receive(data, id);
      }
    },
  });
  const decoder = new TextDecoder();
  const reader = response.body.getReader();
  const cancel = () => {
    void reader.cancel().catch(() => {});
  };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      parser.feed(decoder.decode(value, { stream: true }));
    }
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
  }
}
