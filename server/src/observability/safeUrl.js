import { isSecretKey, isPersonalKey, REDACTED } from './redact.js';

/**
 * ==========================================================================
 *  A REQUEST URL FIT FOR A LOG LINE  (Security Fix 4)
 * ==========================================================================
 *
 * A URL is logged on every request (the access log), on every error (the error
 * handler) and in the route-not-found message. Some URLs carry a credential in
 * the query string — `GET /invoices/file?token=…` is a working invoice link
 * until it expires — and a log drain is read by far more people than the
 * invoice was meant for.
 *
 * So the query string is rebuilt with the VALUE of every parameter whose NAME
 * the redactor treats as secret or personal (`token`, `signature`, `email`,
 * `phone`, …) replaced. The same key rules as every other log field: one list,
 * decided in observability/redact.js. The path and the other parameters are
 * kept, because "which endpoint, with which page and filter" is what an
 * incident needs.
 *
 * Never throws: a URL it cannot parse is reduced to its path.
 */
export function safeUrl(raw) {
  const url = String(raw ?? '');
  const queryAt = url.indexOf('?');
  if (queryAt === -1) return url;

  const path = url.slice(0, queryAt);
  try {
    const params = new URLSearchParams(url.slice(queryAt + 1));
    const kept = [];
    for (const [key, value] of params) {
      const hidden = isSecretKey(key) || isPersonalKey(key);
      kept.push(`${encodeURIComponent(key)}=${hidden ? REDACTED : encodeURIComponent(value)}`);
    }
    return kept.length ? `${path}?${kept.join('&')}` : path;
  } catch {
    return path;
  }
}

/** `safeUrl` of the request's original URL. */
export function safeRequestUrl(req) {
  return safeUrl(req?.originalUrl ?? req?.url ?? '');
}

export default safeUrl;
