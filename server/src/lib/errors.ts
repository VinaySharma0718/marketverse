export class AppError extends Error {
  constructor(public status: number, public code: string, message: string, public details?: unknown) {
    super(message);
  }
}
export const bad = (code: string, msg: string, details?: unknown) => new AppError(400, code, msg, details);
export const notFound = (msg = "Not found") => new AppError(404, "not_found", msg);
export const forbidden = (msg = "Forbidden") => new AppError(403, "forbidden", msg);
export const conflict = (code: string, msg: string) => new AppError(409, code, msg);
