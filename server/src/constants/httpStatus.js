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
  /**
   * Photo/file storage (Cloudinary) is not configured on this deployment. A
   * 503 the apps can turn into "Photo upload is not available yet" rather
   * than a generic failure.
   */
  MEDIA_STORAGE_UNAVAILABLE: 'MEDIA_STORAGE_UNAVAILABLE',
  /**
   * Retail replacement requests (docs/REPLACEMENTS_API.md). The specific
   * reason is in `errors[0].message` under `field: 'notAllowedReason'`.
   */
  REPLACEMENT_NOT_ALLOWED: 'REPLACEMENT_NOT_ALLOWED',
  /** This order line already has a replacement request — one per line, ever. */
  REPLACEMENT_ALREADY_REQUESTED: 'REPLACEMENT_ALREADY_REQUESTED',
  /** The requested status change is not allowed from the request's current status. */
  REPLACEMENT_TRANSITION_NOT_ALLOWED: 'REPLACEMENT_TRANSITION_NOT_ALLOWED',
  /** Somebody else changed the request first; reload it and try again. */
  REPLACEMENT_CHANGED_CONCURRENTLY: 'REPLACEMENT_CHANGED_CONCURRENTLY',
});
