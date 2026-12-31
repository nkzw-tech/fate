/** A field failure with a code and message intended for the client. */
export class FateFieldError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FateFieldError';
    this.code = code;
  }
}
