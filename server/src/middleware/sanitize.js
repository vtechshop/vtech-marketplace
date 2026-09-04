/**
 * Strips MongoDB operator injection from incoming data.
 *
 * A body like `{ "email": { "$gt": "" } }` turns a findOne into "any user"
 * unless keys beginning with `$` are removed. Keys containing `.` are removed
 * too, since they address nested paths in an update document.
 *
 * Written in-house on purpose: `express-mongo-sanitize` (and `hpp`) reassign
 * `req.query`, which Express 5 exposes as a read-only getter, so they throw at
 * runtime. Mutating the object in place is both safe and version-proof.
 */

const FORBIDDEN_KEY = /^\$|\./;

function scrub(value, depth = 0) {
  if (depth > 10 || value === null || typeof value !== 'object') return;

  if (Array.isArray(value)) {
    for (const item of value) scrub(item, depth + 1);
    return;
  }

  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEY.test(key)) {
      delete value[key];
    } else {
      scrub(value[key], depth + 1);
    }
  }
}

export function sanitizeRequest(req, _res, next) {
  scrub(req.body);
  scrub(req.params);
  // req.query is a getter in Express 5 — mutate the object it returns, never
  // replace the property.
  scrub(req.query);
  return next();
}

export default sanitizeRequest;
