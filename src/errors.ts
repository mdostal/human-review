/** An expected refusal. `code` is part of the API; `message` is for people. */
export class Refusal extends Error {
  code: string;
  status: number;
  /** More fields for the caller, such as the page's address. */
  extra?: Record<string, unknown>;

  constructor(code: string, message: string, status = 409, extra?: Record<string, unknown>) {
    super(message);
    this.code = code;
    this.status = status;
    this.extra = extra;
  }
}

export const invalid = (message: string) => new Refusal("invalid-input", message, 400);
