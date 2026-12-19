import { isRecord } from './record.ts';

export async function readErrorResponse(response: Response) {
  const message = response.statusText || `HTTP ${response.status}`;
  const type = response.headers.get('content-type')?.split(';', 1)[0].trim().toLowerCase();
  if (type === 'text/html' || type === 'application/xhtml+xml') {
    void response.body?.cancel().catch(() => {});
    return { message };
  }

  // Some servers send protocol errors as text/plain or without a content type.
  const text = await response.text().catch(() => '');
  try {
    const payload: unknown = JSON.parse(text);
    if (isRecord(payload)) {
      return { message, payload };
    }
  } catch {
    // Only plain text can be used directly as an error message.
  }
  return { message: type === 'text/plain' && text ? text : message };
}
