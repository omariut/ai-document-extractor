import type { FastifyError, FastifyInstance } from "fastify";
import type { ErrorResponse } from "@extractor/contracts";
import { ZodError, z } from "zod";

/** Throw from a handler to send `{ error: { code, message } }` with this status. */
export class HttpError extends Error {
  constructor(
    readonly statusCode: number,
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "HttpError";
  }
}

export const notFound = (message: string): HttpError => new HttpError(404, "not_found", message);
export const conflict = (code: string, message: string): HttpError =>
  new HttpError(409, code, message);
export const badRequest = (code: string, message: string): HttpError =>
  new HttpError(400, code, message);

// Fastify/plugin error codes we rename to stable API codes.
const FASTIFY_CODES: Record<string, string> = {
  FST_REQ_FILE_TOO_LARGE: "file_too_large",
  FST_FILES_LIMIT: "too_many_files",
  FST_INVALID_MULTIPART_CONTENT_TYPE: "multipart_required",
  FST_ERR_CTP_INVALID_MEDIA_TYPE: "unsupported_media_type",
};

const body = (code: string, message: string): ErrorResponse => ({ error: { code, message } });

/** Every error leaves the API in the shared ErrorResponse shape; 5xx details stay in the log. */
export function registerErrorHandlers(app: FastifyInstance): void {
  app.setErrorHandler((err: FastifyError | HttpError | ZodError, request, reply) => {
    if (err instanceof HttpError) {
      return reply.status(err.statusCode).send(body(err.code, err.message));
    }
    if (err instanceof ZodError) {
      return reply.status(400).send(body("validation_error", z.prettifyError(err)));
    }
    const status = err.statusCode ?? 500;
    if (status < 500) {
      const code = FASTIFY_CODES[err.code] ?? err.code.toLowerCase();
      return reply.status(status).send(body(code, err.message));
    }
    request.log.error({ err }, "unhandled error");
    return reply.status(500).send(body("internal_error", "Internal server error"));
  });

  app.setNotFoundHandler((request, reply) =>
    reply.status(404).send(body("not_found", `Route ${request.method} ${request.url} not found`)),
  );
}
