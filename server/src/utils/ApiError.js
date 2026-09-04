import { HTTP_STATUS, ERROR_CODES } from '../constants/httpStatus.js';

/**
 * An error we deliberately threw and whose message is safe to show a user.
 *
 * `isOperational` is the important flag: the central error handler shows the
 * message of an operational error, but replaces the message of an unexpected
 * one (a TypeError, a driver crash) with a generic string so internals never
 * leak. Named static factories keep controllers readable.
 */
export default class ApiError extends Error {
  constructor(statusCode, message, { code, errors = [], isOperational = true, cause } = {}) {
    super(message, { cause });

    this.name = 'ApiError';
    this.statusCode = statusCode;
    this.code = code ?? ERROR_CODES.INTERNAL_ERROR;
    this.errors = errors;
    this.isOperational = isOperational;

    Error.captureStackTrace?.(this, ApiError);
  }

  static badRequest(message = 'Bad request', options = {}) {
    return new ApiError(HTTP_STATUS.BAD_REQUEST, message, {
      code: ERROR_CODES.VALIDATION_ERROR,
      ...options,
    });
  }

  static validation(message = 'Validation failed', errors = []) {
    return new ApiError(HTTP_STATUS.UNPROCESSABLE_ENTITY, message, {
      code: ERROR_CODES.VALIDATION_ERROR,
      errors,
    });
  }

  static unauthorized(message = 'Authentication required', options = {}) {
    return new ApiError(HTTP_STATUS.UNAUTHORIZED, message, {
      code: ERROR_CODES.UNAUTHENTICATED,
      ...options,
    });
  }

  static forbidden(message = 'You do not have permission to perform this action', options = {}) {
    return new ApiError(HTTP_STATUS.FORBIDDEN, message, {
      code: ERROR_CODES.FORBIDDEN,
      ...options,
    });
  }

  static notFound(message = 'Resource not found', options = {}) {
    return new ApiError(HTTP_STATUS.NOT_FOUND, message, {
      code: ERROR_CODES.NOT_FOUND,
      ...options,
    });
  }

  static conflict(message = 'Resource already exists', options = {}) {
    return new ApiError(HTTP_STATUS.CONFLICT, message, {
      code: ERROR_CODES.CONFLICT,
      ...options,
    });
  }

  static tooManyRequests(message = 'Too many requests, please try again later', options = {}) {
    return new ApiError(HTTP_STATUS.TOO_MANY_REQUESTS, message, {
      code: ERROR_CODES.RATE_LIMITED,
      ...options,
    });
  }

  static internal(message = 'Something went wrong', options = {}) {
    return new ApiError(HTTP_STATUS.INTERNAL_SERVER_ERROR, message, {
      code: ERROR_CODES.INTERNAL_ERROR,
      isOperational: false,
      ...options,
    });
  }

  static serviceUnavailable(message = 'Service temporarily unavailable', options = {}) {
    return new ApiError(HTTP_STATUS.SERVICE_UNAVAILABLE, message, {
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      ...options,
    });
  }
}
