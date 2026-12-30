/**
 * A 2xx answer the app cannot read. It is neither an HTTP status error (`ApiError`) nor a network failure
 * (`TypeError`). It carries nothing from the response, so its content cannot reach the screen or a log.
 */
export class InvalidResponseError extends Error {
  constructor() {
    super('The server response could not be read.');
    this.name = 'InvalidResponseError';
  }
}

/** Returns `value` when `guard` accepts the whole of it. */
export function expectResponse<T>(
  value: unknown,
  guard: (value: unknown) => value is T,
): T {
  if (!guard(value)) throw new InvalidResponseError();
  return value;
}

/** An intentionally empty success: `apiRequest` yields `undefined` for a `204` only. */
export function expectNoContent(value: unknown): void {
  if (value !== undefined) throw new InvalidResponseError();
}
