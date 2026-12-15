/** An error whose message is safe to show to the caller. */
export class UserError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 404 | 409 | 502 = 400) {
    super(message);
  }
}

export function koraUnavailable(error: unknown): never {
  console.error('Kora read failed:', error instanceof Error ? error.message : error);
  throw new UserError('Kora could not answer right now. Try again later.', 502);
}
