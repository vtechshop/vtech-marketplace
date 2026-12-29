import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import env from '../config/env.js';
import { HTTP_STATUS, ERROR_CODES } from '../constants/httpStatus.js';

/**
 * Rate limiting.
 *
 * `globalLimiter` protects the whole API from a single noisy client.
 * `authLimiter` is much stricter and guards the credential endpoints, where
 * the threat is password spraying rather than general load.
 *
 * Both emit the same error envelope as everything else so the frontend has one
 * failure shape to handle.
 */

function limitReachedResponse(_req, res) {
  return res.status(HTTP_STATUS.TOO_MANY_REQUESTS).json({
    success: false,
    message: 'Too many requests. Please try again later.',
    code: ERROR_CODES.RATE_LIMITED,
  });
}

const baseOptions = {
  standardHeaders: 'draft-7',
  legacyHeaders: false,
  handler: limitReachedResponse,
};

export const globalLimiter = rateLimit({
  ...baseOptions,
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  limit: env.RATE_LIMIT_MAX,
});

export const authLimiter = rateLimit({
  ...baseOptions,
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  limit: env.AUTH_RATE_LIMIT_MAX,
  // Successful sign-ins should not count towards the limit; only failures do.
  skipSuccessfulRequests: true,
  // Bucket by email + IP so one attacker cannot lock out an entire office NAT,
  // while still stopping a spray against many accounts from one address.
  //
  // ipKeyGenerator takes the IP STRING, not (req, res) - passing the request
  // stringifies to '[object Object]', which silently drops the IP from the key
  // and leaves spraying across many accounts from one address unmetered.
  // It also normalises an IPv6 address to its subnet prefix.
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase() : 'anonymous';
    return `${ipKeyGenerator(req.ip)}:${email}`;
  },
});

/**
 * Password reset requests.
 *
 * SEPARATE FROM `authLimiter` FOR ONE SPECIFIC REASON: that limiter sets
 * `skipSuccessfulRequests`, so only failed attempts are counted. The reset
 * request endpoint answers 200 to everything — it must, or it becomes an
 * account enumeration oracle — which means `authLimiter` would count exactly
 * nothing and the endpoint would be unmetered. Anyone could then use it as a
 * free mail cannon aimed at a third party's inbox, or to burn through reset
 * links for an account they do not own.
 *
 * So every request counts here, successful or not, and the ceiling is low: a
 * person who genuinely needs a reset link needs one or two, not twenty.
 *
 * Keyed by address AND IP, like `authLimiter`, so one attacker cannot lock a
 * shared office NAT out of the reset flow, while a spray across many addresses
 * from one source still meters.
 */
export const passwordResetLimiter = rateLimit({
  ...baseOptions,
  windowMs: env.RATE_LIMIT_WINDOW_MS,
  limit: env.PASSWORD_RESET_RATE_LIMIT_MAX,
  keyGenerator: (req) => {
    const email = typeof req.body?.email === 'string' ? req.body.email.toLowerCase() : 'anonymous';
    return `${ipKeyGenerator(req.ip)}:${email}`;
  },
});

export default globalLimiter;

/**
 * Payment gateway callbacks (Phase E).
 *
 * Separate from `globalLimiter` because the traffic shape is different: a real
 * gateway sends a handful of callbacks per payment, but redelivers in bursts
 * after an outage. The window is short and the ceiling generous, so a legitimate
 * catch-up storm gets through while a signature brute-force does not.
 */
export const webhookLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 120,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  handler: limitReachedResponse,
});

/**
 * The expensive public read surface (Phase N6).
 *
 * A BURST ceiling, over one minute rather than fifteen, layered on top of the
 * global VOLUME ceiling rather than replacing it.
 *
 * The two measure different things and both are needed. `globalLimiter` asks
 * "how much has this address asked for?" — and 300 requests in fifteen minutes
 * is an ordinary shopping session. It cannot ask "how much did each request
 * COST?", and search is where that difference lives: a product page is one
 * document fetched by `_id`, whereas `/catalog/search` is a regex `$or` across
 * the catalogue plus a faceted count in the same pipeline. Three hundred of
 * those is not an ordinary session, it is a scrape.
 *
 * Keyed by IP alone, deliberately. The surface is public — most callers have no
 * identity to key on — and keying by an optional token would let an attacker
 * escape the bucket simply by not sending one.
 */
export const searchLimiter = rateLimit({
  ...baseOptions,
  windowMs: env.SEARCH_RATE_LIMIT_WINDOW_MS,
  limit: env.SEARCH_RATE_LIMIT_MAX,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
});

/**
 * "Use current location" address lookups. Per signed-in customer: a person
 * presses the button a handful of times; a loop pressing it is trying to use
 * the server as a free geocoding proxy (and would breach the provider's
 * one-request-a-second rule for everyone).
 */
export const reverseGeocodeLimiter = rateLimit({
  ...baseOptions,
  windowMs: 10 * 60 * 1000,
  limit: 30,
  keyGenerator: (req) => (req.auth?.userId ? `user:${req.auth.userId}` : ipKeyGenerator(req.ip)),
});

/**
 * Cashfree Easy Split vendor submissions and status checks.
 *
 * Each one is a call to Cashfree on the seller's behalf, and a submission
 * carries a bank account number: a tight per-seller limit keeps a stuck form
 * or a script from hammering the gateway (or guessing accounts).
 */
export const easySplitLimiter = rateLimit({
  ...baseOptions,
  windowMs: 15 * 60 * 1000,
  limit: 10,
  keyGenerator: (req) => (req.auth?.userId ? `user:${req.auth.userId}` : ipKeyGenerator(req.ip)),
});

/**
 * Sponsored ad event reports (Phase I).
 *
 * Higher than the webhook limiter because a browsing session legitimately
 * reports several impressions per page, and far below the global limit because
 * a flood of reports is the obvious way to brute-force a placement signature.
 * The signature is the real guard; this makes the attempt expensive.
 */
export const adEventLimiter = rateLimit({
  windowMs: 60 * 1000,
  max: 240,
  standardHeaders: true,
  legacyHeaders: false,
  keyGenerator: (req) => ipKeyGenerator(req.ip),
  handler: limitReachedResponse,
});

/**
 * Phase 3 — business buyer application writes (details, uploads, submit).
 *
 * Per ACCOUNT, not per address: the route is behind `authenticate`, and an
 * office of buyers behind one NAT must not share a bucket. Generous for a
 * person filling in a form; a ceiling for a script uploading files in a loop
 * (uploads cost storage, and every submission lands in a reviewer's queue).
 */
export const buyerApplicationLimiter = rateLimit({
  ...baseOptions,
  windowMs: 15 * 60 * 1000,
  limit: 40,
  keyGenerator: (req) => (req.auth?.userId ? `user:${req.auth.userId}` : ipKeyGenerator(req.ip)),
});
