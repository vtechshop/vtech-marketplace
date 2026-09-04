/**
 * Wraps an async route handler so a rejected promise reaches `next()` and
 * therefore the central error handler.
 *
 * Express 5 forwards rejected promises automatically, but keeping this wrapper
 * makes the intent explicit at every call site and keeps handlers portable if
 * the framework version ever changes.
 *
 *   router.get('/', asyncHandler(async (req, res) => { ... }))
 */
export default function asyncHandler(handler) {
  return function wrappedHandler(req, res, next) {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}
