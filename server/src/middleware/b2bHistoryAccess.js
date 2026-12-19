import ApiError from '../utils/ApiError.js';
import { PERMISSIONS } from '../constants/permissions.js';
import BusinessBuyerApplication from '../models/BusinessBuyerApplication.js';

/**
 * Phase 3 — who may read (and act on) their OWN wholesale history.
 *
 * `B2B_HISTORY_READ_OWN` is held by CUSTOMER so that a business buyer whose
 * access is under review (migration 031), refused or withdrawn keeps their
 * requests, quotations, chats and orders. But the permission alone would also
 * open those routes to every shopper, vendor and affiliate who never had a
 * wholesale relationship — a boundary the platform has always kept (403, not an
 * empty list). So the permission is necessary, not sufficient:
 *
 *   - an account that may request quotes (an approved or, while verification
 *     is off, any business buyer — and administrators) passes as before;
 *   - any other account passes only if it holds the permission AND has a
 *     business buyer application, in any status.
 *
 * Every read behind this is still scoped to the caller in the services.
 */
export async function requireB2bHistory(req, _res, next) {
  try {
    if (!req.auth) throw ApiError.internal('requireB2bHistory was used without authenticate()');
    const permissions = req.auth.permissions ?? [];
    if (permissions.includes(PERMISSIONS.B2B_QUOTE_REQUEST)) return next();

    const forbidden = () => ApiError.forbidden('You do not have permission to perform this action');
    if (!permissions.includes(PERMISSIONS.B2B_HISTORY_READ_OWN)) return next(forbidden());

    const hasApplication = await BusinessBuyerApplication.exists({
      user: req.auth.userId,
    });
    return hasApplication ? next() : next(forbidden());
  } catch (error) {
    return next(error);
  }
}

/**
 * The buyer side of conversations. Before Phase 3 these reads needed only
 * `CHAT_READ` (business buyers, sellers, administrators), and they still pass
 * on it unchanged — the platform behaves as before. Phase 3 adds one group:
 * an account moved to verification (now a customer, without `CHAT_READ`)
 * keeps reading its past threads, under the same rule as the rest of its
 * history. Every read is still limited to the caller's own conversations by the
 * service.
 */
export function requireB2bConversationHistory(req, res, next) {
  if (req.auth?.permissions?.includes(PERMISSIONS.CHAT_READ)) return next();
  return requireB2bHistory(req, res, next);
}
