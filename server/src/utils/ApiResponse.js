import { HTTP_STATUS } from '../constants/httpStatus.js';

/**
 * Every successful response leaves the API through one of these helpers, so
 * the client can rely on a single shape:
 *
 *   { success: true, message, data, meta? }
 *
 * Failures are shaped by `middleware/errorHandler.js` as:
 *
 *   { success: false, message, code, errors? }
 *
 * `success` is the discriminator the axios interceptor keys off.
 */

export function sendSuccess(res, { data = null, message = 'Success', statusCode = HTTP_STATUS.OK, meta } = {}) {
  const body = { success: true, message, data };
  if (meta) body.meta = meta;
  return res.status(statusCode).json(body);
}

export function sendCreated(res, { data = null, message = 'Created successfully', meta } = {}) {
  return sendSuccess(res, { data, message, meta, statusCode: HTTP_STATUS.CREATED });
}

export function sendNoContent(res) {
  return res.status(HTTP_STATUS.NO_CONTENT).send();
}

/**
 * Standard pagination envelope. Every list endpoint should use this so the
 * frontend can share one pagination component across all modules.
 */
export function buildPaginationMeta({ page, limit, total }) {
  const safeLimit = Math.max(1, limit);
  const totalPages = Math.max(1, Math.ceil(total / safeLimit));

  return {
    page,
    limit: safeLimit,
    total,
    totalPages,
    hasNextPage: page < totalPages,
    hasPrevPage: page > 1,
  };
}

/**
 * @param {object} [options.meta]  extra envelope metadata, merged BESIDE the
 *   pagination block rather than replacing it. Phase M needs it so a search can
 *   carry its sponsored placements, applied filters and category breadcrumb
 *   without any of them being mistaken for a result.
 *
 *   `pagination` is spread last, so a caller cannot overwrite it by accident
 *   and hand a client page numbers that disagree with the data.
 */
export function sendPaginated(res, { items, page, limit, total, message = 'Success', meta }) {
  return sendSuccess(res, {
    data: items,
    message,
    meta: { ...meta, pagination: buildPaginationMeta({ page, limit, total }) },
  });
}
