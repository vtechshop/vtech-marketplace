export const HTTP_STATUS = Object.freeze({
  OK: 200,
  CREATED: 201,
  NO_CONTENT: 204,
  BAD_REQUEST: 400,
  UNAUTHORIZED: 401,
  FORBIDDEN: 403,
  NOT_FOUND: 404,
  CONFLICT: 409,
  UNPROCESSABLE_ENTITY: 422,
  TOO_MANY_REQUESTS: 429,
  INTERNAL_SERVER_ERROR: 500,
  SERVICE_UNAVAILABLE: 503,
});

/**
 * Stable, machine-readable error codes.
 *
 * The frontend switches on these, never on the human-readable `message`, so
 * copy can be reworded without breaking client behaviour.
 */
export const ERROR_CODES = Object.freeze({
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  UNAUTHENTICATED: 'UNAUTHENTICATED',
  INVALID_CREDENTIALS: 'INVALID_CREDENTIALS',
  TOKEN_EXPIRED: 'TOKEN_EXPIRED',
  TOKEN_INVALID: 'TOKEN_INVALID',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  CONFLICT: 'CONFLICT',
  RATE_LIMITED: 'RATE_LIMITED',
  PAYLOAD_TOO_LARGE: 'PAYLOAD_TOO_LARGE',
  UPLOAD_FAILED: 'UPLOAD_FAILED',
  SERVICE_UNAVAILABLE: 'SERVICE_UNAVAILABLE',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
  /** A buyer's negotiation text held an email address or phone number (Security Fix 5). */
  CONTACT_DETAILS_NOT_ALLOWED: 'CONTACT_DETAILS_NOT_ALLOWED',
  /**
   * Phase 3. A wholesale action by an account that is not an approved business
   * buyer. Its own code so the apps can show "apply / your application is
   * pending" rather than a bare "not allowed".
   */
  B2B_VERIFICATION_REQUIRED: 'B2B_VERIFICATION_REQUIRED',
});
