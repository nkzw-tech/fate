export class FateFieldError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = 'FateFieldError';
    this.code = code;
  }
}
