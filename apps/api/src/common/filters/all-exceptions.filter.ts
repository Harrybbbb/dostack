import { type ArgumentsHost, Catch, type ExceptionFilter, HttpException, HttpStatus, Logger } from "@nestjs/common";
import { type ApiError } from "@agentos/contracts";
import { type Request, type Response } from "express";

const CODE_BY_STATUS: Record<number, string> = {
  [HttpStatus.BAD_REQUEST]: "BAD_REQUEST",
  [HttpStatus.UNAUTHORIZED]: "UNAUTHENTICATED",
  [HttpStatus.FORBIDDEN]: "FORBIDDEN",
  [HttpStatus.NOT_FOUND]: "NOT_FOUND",
  [HttpStatus.CONFLICT]: "CONFLICT",
  [HttpStatus.UNPROCESSABLE_ENTITY]: "VALIDATION_FAILED",
  [HttpStatus.TOO_MANY_REQUESTS]: "RATE_LIMITED",
  [HttpStatus.SERVICE_UNAVAILABLE]: "SERVICE_UNAVAILABLE",
};

/**
 * Converts every error into the `ApiError` envelope. Unexpected errors are
 * logged server-side and returned as a generic 500 so internals never leak.
 */
@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost): void {
    const http = host.switchToHttp();
    const req = http.getRequest<Request & { id?: string }>();
    const res = http.getResponse<Response>();
    const requestId = typeof req.id === "string" ? req.id : undefined;

    let status = HttpStatus.INTERNAL_SERVER_ERROR;
    let body: ApiError = { error: { code: "INTERNAL_ERROR", message: "An unexpected error occurred.", requestId } };

    if (exception instanceof HttpException) {
      status = exception.getStatus();
      const response = exception.getResponse();
      const explicit = typeof response === "object" && response !== null ? (response as Record<string, unknown>) : {};
      body = {
        error: {
          code: typeof explicit.code === "string" ? explicit.code : (CODE_BY_STATUS[status] ?? `HTTP_${status}`),
          message: typeof explicit.message === "string" ? explicit.message : exception.message,
          requestId,
          ...(explicit.details !== undefined ? { details: explicit.details } : {}),
        },
      };
    } else {
      this.logger.error({ err: exception, requestId }, "Unhandled exception");
    }

    res.status(status).json(body);
  }
}
