export class AppError extends Error {
  constructor(statusCode, code, message, details = null) {
    super(message);
    this.name = 'AppError';
    this.statusCode = statusCode;
    this.code = code;
    this.details = details;
    Error.captureStackTrace(this, this.constructor);
  }
}

export const Errors = {
  badRequest: (message, details = null, code = 'BAD_REQUEST') =>
    new AppError(400, code, message, details),
  unauthorized: (message = 'Authentication required', code = 'UNAUTHORIZED') =>
    new AppError(401, code, message),
  forbidden: (message = 'Insufficient permissions', code = 'FORBIDDEN') =>
    new AppError(403, code, message),
  notFound: (message = 'Resource not found', code = 'NOT_FOUND') =>
    new AppError(404, code, message),
  conflict: (message, details = null, code = 'CONFLICT') =>
    new AppError(409, code, message, details),
  unprocessable: (message, details = null, code = 'VALIDATION_ERROR') =>
    new AppError(422, code, message, details),
  tooManyRequests: (message = 'Too many requests', code = 'RATE_LIMITED') =>
    new AppError(429, code, message),
  internal: (message = 'Internal server error', code = 'INTERNAL_ERROR') =>
    new AppError(500, code, message),
};
