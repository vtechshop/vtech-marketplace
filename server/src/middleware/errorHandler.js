import mongoose from 'mongoose';
import multer from 'multer';
import { ZodError } from 'zod';
import env from '../config/env.js';
import logger from '../config/logger.js';
import ApiError from '../utils/ApiError.js';
import { safeRequestUrl } from '../observability/safeUrl.js';
import { HTTP_STATUS, ERROR_CODES } from '../constants/httpStatus.js';
import { FAILURE } from '../constants/observability.js';

/**
 * The single exit point for every failure in the API.
 *
 * Its job is to turn any thrown value — an ApiError we raised, a Mongoose
 * validation error, a Multer limit, a stray TypeError — into one consistent
 * JSON envelope:
 *
 *   { success: false, message, code, errors?, stack? }
 *
 * The `isOperational` distinction is what keeps internals private: errors we
 * raised on purpose show their message, everything else is reported to the
 * client as a generic 500 while the real detail goes to the logs.
 */

/** Map a known third-party error onto our ApiError vocabulary. */
function normalizeError(error) {
  if (error instanceof ApiError) return error;

  // Zod schemas used outside the validate() middleware
  if (error instanceof ZodError) {
    return ApiError.validation(
      'Request validation failed',
      error.issues.map((issue) => ({
        field: issue.path.join('.'),
        message: issue.message,
        code: issue.code,
      })),
    );
  }

  // Schema validation: required fields, enums, min/max
  if (error instanceof mongoose.Error.ValidationError) {
    return ApiError.validation(
      'Validation failed',
      Object.values(error.errors).map((fieldError) => ({
        field: fieldError.path,
        message: fieldError.message,
      })),
    );
  }

  // Malformed ObjectId in a route param
  if (error instanceof mongoose.Error.CastError) {
    return ApiError.badRequest(`Invalid value for '${error.path}'`);
  }

  // Unique index violation
  if (error?.code === 11000) {
    const field = Object.keys(error.keyPattern ?? { field: 1 })[0];
    return ApiError.conflict(`An account with this ${field} already exists`, {
      errors: [{ field, message: 'Already in use' }],
    });
  }

  if (error instanceof multer.MulterError) {
    const message =
      error.code === 'LIMIT_FILE_SIZE'
        ? `File is larger than the ${env.MAX_UPLOAD_SIZE_MB}MB limit`
        : `Upload error: ${error.message}`;

    return new ApiError(HTTP_STATUS.BAD_REQUEST, message, {
      code: ERROR_CODES.PAYLOAD_TOO_LARGE,
    });
  }

  if (error?.type === 'entity.too.large') {
    return new ApiError(HTTP_STATUS.BAD_REQUEST, 'Request body is too large', {
      code: ERROR_CODES.PAYLOAD_TOO_LARGE,
    });
  }

  // Malformed JSON body
  if (error instanceof SyntaxError && 'body' in error) {
    return ApiError.badRequest('Request body is not valid JSON');
  }

  if (error?.name === 'JsonWebTokenError') {
    return ApiError.unauthorized('Invalid token', { code: ERROR_CODES.TOKEN_INVALID });
  }

  if (error?.name === 'TokenExpiredError') {
    return ApiError.unauthorized('Token expired', { code: ERROR_CODES.TOKEN_EXPIRED });
  }

  if (error?.name === 'MongooseServerSelectionError') {
    return ApiError.serviceUnavailable('Database is unavailable');
  }

  // Anything left is unexpected: keep the real error for the logs, but the
  // client gets a generic message.
  return new ApiError(
    error?.statusCode ?? HTTP_STATUS.INTERNAL_SERVER_ERROR,
    error?.message ?? 'Something went wrong',
    { code: ERROR_CODES.INTERNAL_ERROR, isOperational: false, cause: error },
  );
}

// eslint-disable-next-line no-unused-vars -- Express identifies error handlers by arity
export function errorHandler(error, req, res, _next) {
  const normalized = normalizeError(error);
  const isServerError = normalized.statusCode >= HTTP_STATUS.INTERNAL_SERVER_ERROR;

  const logContext = {
    method: req.method,
    // Without secret or personal query values (observability/safeUrl.js).
    path: safeRequestUrl(req),
    statusCode: normalized.statusCode,
    code: normalized.code,
    userId: req.auth?.userId,
    requestId: req.id,
  };

  /**
   * Phase 7. An unexpected 5xx is one of the six named failure kinds.
   *
   * `isOperational: false` is the marker set by normalizeError() for anything
   * that was not an ApiError we raised on purpose — a TypeError, a null
   * dereference, a driver crash. Those are the errors nobody predicted and
   * therefore the ones an error tracker exists for; a 404 or a 422 is the API
   * working correctly and must not be paged on.
   *
   * A 5xx that IS operational — `ApiError.serviceUnavailable('Database is
   * unavailable')` — is deliberately included: we raised it on purpose, but the
   * condition behind it is still an outage somebody has to see.
   *
   * The Error itself is passed as the third argument rather than spread into
   * the context, because `stack` is non-enumerable: `{ ...error }` yields `{}`
   * and the tracker would have nothing to group on.
   */
  if (isServerError || !normalized.isOperational) {
    logger.error(
      normalized.message,
      { ...logContext, failure: FAILURE.UNEXPECTED, stack: error?.stack },
      error instanceof Error ? error : undefined,
    );
  } else {
    logger.warn(normalized.message, logContext);
  }

  // Never leak the details of an unexpected error to the client in production.
  const exposeMessage = normalized.isOperational || !env.isProduction;

  const body = {
    success: false,
    message: exposeMessage ? normalized.message : 'Something went wrong',
    code: normalized.code,
  };

  if (normalized.errors?.length) body.errors = normalized.errors;
  if (req.id) body.requestId = req.id;
  if (!env.isProduction && error?.stack) body.stack = error.stack;

  return res.status(normalized.statusCode).json(body);
}

/**
 * Last-resort process guards. A crashed handler must not take the process down
 * silently, and a rejected promise nobody awaited must be visible in the logs.
 */
export function registerProcessErrorHandlers(shutdown) {
  process.on('unhandledRejection', (reason) => {
    logger.error('Unhandled promise rejection', {
      reason: reason instanceof Error ? reason.message : String(reason),
      stack: reason instanceof Error ? reason.stack : undefined,
    });
    shutdown('unhandledRejection', 1);
  });

  process.on('uncaughtException', (error) => {
    logger.error('Uncaught exception', { message: error.message, stack: error.stack });
    shutdown('uncaughtException', 1);
  });
}

export default errorHandler;
