/** An expected refusal. `code` is part of the API; `message` is for people. */
export class Refusal extends Error {
  code: string;
  status: number;

  constructor(code: string, message: string, status = 409) {
    super(message);
    this.code = code;
    this.status = status;
  }
}

export const invalid = (message: string) => new Refusal("invalid-input", message, 400);
