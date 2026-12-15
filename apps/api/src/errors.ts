/** An error whose message is safe to show to the caller. */
export class UserError extends Error {
  constructor(message: string, readonly status: 400 | 401 | 404 | 409 | 502 = 400) {
    super(message);
  }
}

/** For `.catch()` on a read. `name` is the provider's. */
export function unavailable(name: string) {
  return (error: unknown): never => {
    console.error(`${name} read failed:`, error instanceof Error ? error.message : error);
    throw new UserError(`${name} could not answer right now. Try again later.`, 502);
  };
}
