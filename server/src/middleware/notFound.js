import ApiError from '../utils/ApiError.js';

/**
 * Terminal 404 handler. Mounted after every route so an unmatched request
 * becomes a normal ApiError and exits through the same envelope as any other
 * failure, instead of Express's default HTML error page.
 */
export function notFound(req, _res, next) {
  next(ApiError.notFound(`Route not found: ${req.method} ${req.originalUrl}`));
}

export default notFound;
