/** A field failure with a code and message intended for the client. */
export class FateFieldError extends Error {
  /** A public code that lets the client distinguish field failures. */
  readonly code: string;

  /** Creates a field error with a message that can be shown to the client. */
  constructor(code: string, message: string) {
    super(message);
    this.name = 'FateFieldError';
    this.code = code;
  }
}
