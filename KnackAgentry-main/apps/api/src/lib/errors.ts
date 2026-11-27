/** application/problem+json errors with a stable code (spec 8.5). */
export class ApiError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string,
    public fields?: { path: string; message: string }[],
  ) {
    super(message);
  }
}

export const notFound = (what = 'Resource') => new ApiError(404, 'not_found', `${what} not found`);
export const forbidden = () => new ApiError(403, 'forbidden', 'You do not have permission to do this');
export const conflict = (code: string, message: string) => new ApiError(409, code, message);
export const gateFailed = (message: string) => new ApiError(409, 'gate_failed', message);
export const badRequest = (code: string, message: string) => new ApiError(400, code, message);
