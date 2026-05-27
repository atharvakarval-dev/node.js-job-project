/**
 * Global error handler for Fastify.
 *
 * Normalizes all errors into a consistent JSON structure and sets
 * appropriate HTTP status codes. Handles three categories:
 * 1. AppError — application-level errors with known status codes
 * 2. Fastify validation errors — schema validation failures (400)
 * 3. Unknown errors — unexpected failures (500) with full error logging
 *
 * @module middleware/error-handler
 */
import type { FastifyRequest, FastifyReply } from 'fastify';
import { AppError } from '../models/types.js';

/**
 * Structured error response shape returned by all error responses.
 */
interface ErrorResponse {
  error: {
    code: string;
    message: string;
    statusCode: number;
    details?: unknown;
  };
}

/**
 * Fastify-compatible error handler function.
 *
 * Assign to `fastify.setErrorHandler(errorHandler)` in your application setup.
 *
 * @param error - The thrown error
 * @param request - The incoming Fastify request
 * @param reply - The Fastify reply object
 */
export function errorHandler(
  error: Error,
  request: FastifyRequest,
  reply: FastifyReply,
): void {
  let response: ErrorResponse;
  let statusCode: number;

  // ─── 1. Application-level errors ─────────────────────────────────────────
  if (error instanceof AppError) {
    statusCode = error.statusCode;
    response = {
      error: {
        code: error.code,
        message: error.message,
        statusCode,
        ...(error.details !== undefined && { details: error.details }),
      },
    };

    // Only log server errors at error level; client errors at warn
    if (statusCode >= 500) {
      request.log.error({ err: error, statusCode }, error.message);
    } else {
      request.log.warn({ statusCode, code: error.code }, error.message);
    }
  }
  // ─── 2. Fastify validation errors ────────────────────────────────────────
  else if ('validation' in error && Array.isArray((error as Record<string, unknown>).validation)) {
    statusCode = 400;
    const validationError = error as Error & {
      validation: unknown[];
      validationContext?: string;
    };

    response = {
      error: {
        code: 'VALIDATION_ERROR',
        message: validationError.message || 'Request validation failed',
        statusCode,
        details: {
          validation: validationError.validation,
          context: validationError.validationContext,
        },
      },
    };

    request.log.warn(
      { validation: validationError.validation },
      'Request validation failed',
    );
  }
  // ─── 3. Unknown / unexpected errors ──────────────────────────────────────
  else {
    statusCode = 500;
    response = {
      error: {
        code: 'INTERNAL_ERROR',
        message: 'Internal server error',
        statusCode,
      },
    };

    // Log the full error for debugging — never expose internals to the client
    request.log.error(
      {
        err: error,
        stack: error.stack,
        name: error.name,
      },
      `Unhandled error: ${error.message}`,
    );
  }

  void reply.status(statusCode).send(response);
}
