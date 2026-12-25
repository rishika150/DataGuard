import { HttpException } from '@nestjs/common';

export class AppError extends HttpException {
  constructor(
    status: number,
    readonly code: string,
    message: string,
  ) {
    super({ code, message }, status);
  }
}
export const badRequest = (message: string, code = 'VALIDATION_FAILED') => new AppError(400, code, message);
export const unauthorized = () => new AppError(401, 'UNAUTHENTICATED', 'Authentication required');
export const forbidden = (message = 'Your role does not permit this action') => new AppError(403, 'FORBIDDEN', message);
export const notFound = (what: string) => new AppError(404, 'NOT_FOUND', `${what} not found`);
export const conflict = (code: string, message: string) => new AppError(409, code, message);
export const tooMany = (message: string) => new AppError(429, 'RATE_LIMITED', message);
