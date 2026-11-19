import ApiError from '../utils/ApiError.js';
import { safeRequestUrl } from '../observability/safeUrl.js';

/**
 * Terminal 404 handler. Mounted after every route so an unmatched request
 * becomes a normal ApiError and exits through the same envelope as any other
 * failure, instead of Express's default HTML error page.
 */
export function notFound(req, _res, next) {
  // The message is returned and logged, so it carries the cleaned URL.
  next(ApiError.notFound(`Route not found: ${req.method} ${safeRequestUrl(req)}`));
}

export default notFound;
