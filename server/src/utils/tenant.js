import mongoose from 'mongoose';
import ApiError from './ApiError.js';

/**
 * THE TENANT IS NEVER OPTIONAL.
 *
 * A seller-scoped read is `findOne({ _id, seller: sellerId })`. If a caller
 * ever passed no `sellerId`, the safety of that query would rest on how the
 * driver treats `seller: undefined` (docs/SECURITY_FOLLOWUPS.md records a
 * probe showing it matches nothing; dispute.service.js records an older
 * version that dropped it). Neither is a guarantee worth building a
 * multi-store platform on.
 *
 * So every seller-scoped service entry point states it: no valid seller id is
 * a REFUSAL (403), never an unscoped read. That is the project's fail-closed
 * convention for owner-scoped services (Security Fix 5,
 * tests/integration/securityFix5.api.test.js: 403 or 404). Routes always
 * supply the id from the session (`requireSellerContext`), so a user can never
 * reach this; a future caller that forgets fails in its first test, and the
 * `errors[0].message` names the function that was called without a seller.
 *
 * Returns the id as a string, for use in the filter.
 */
export function assertTenantId(sellerId, where = 'a seller-scoped query') {
  const value = sellerId?._id ?? sellerId;
  if (!value || !mongoose.isValidObjectId(value)) {
    throw ApiError.forbidden('A seller account is required for this request', {
      errors: [{ field: 'seller', message: `${where} was called without a seller id` }],
    });
  }
  return String(value);
}

export default assertTenantId;
