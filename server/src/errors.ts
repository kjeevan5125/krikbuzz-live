/** An error that is safe to show to the caller. Anything else becomes a generic 500. */
export class ApiError extends Error {
  constructor(public status: number, public code: string, message: string, public headers: Record<string, string> = {}) {
    super(message);
  }
}
