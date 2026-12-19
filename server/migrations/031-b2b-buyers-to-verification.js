/**
 * Existing business buyers move to verification (Phase 3).
 *
 * DO NOT RUN without the owner's go-ahead. The safe order is:
 *   1. deploy (the switch `b2bVerification.enforced` is OFF: nothing changes);
 *   2. DRY RUN, read-only, and give the report to the owner:
 *        node scripts/b2b-migration-031-dry-run.js
 *   3. with the owner's approval, run this migration; check the result;
 *   4. right before switching ON, run the dry run and this migration AGAIN
 *      (safe to repeat) so accounts that became business buyers meanwhile
 *      are moved too;
 *   5. turn the switch ON in Admin → Settings;
 *   6. send the one-time notice ONLY after the owner approves its wording:
 *        scripts/send-b2b-verification-notice.js --send --confirm
 *
 * What this changes, for every NON-ADMIN account holding B2B_BUYER that has no
 * APPROVED business buyer application:
 *
 *   applications  the account's open application (DRAFT / PENDING /
 *                 CHANGES_REQUESTED) is marked legacy, or a new DRAFT is made
 *                 (source MIGRATION). It records:
 *                   legacy.payableOrders — the account's UNPAID wholesale orders
 *                     (PENDING or PAYMENT_PENDING, made from a quotation) that
 *                     exist NOW. These alone may still be paid before approval
 *                     (owner's decision 3).
 *                   legacy.noticeStatus = PREPARED — the notice is NOT sent.
 *   users.roles   B2B_BUYER is removed and CUSTOMER added, so the account can
 *                 still sign in, shop retail, and read and act on its wholesale
 *                 history (B2B_HISTORY_READ_OWN). Other roles are untouched.
 *
 * What it never touches: orders, payments, quotations, RFQs, conversations,
 * messages, disputes, documents. Nothing is deleted.
 *
 * Idempotent: an account that no longer holds B2B_BUYER is not selected again,
 * and an application already marked legacy keeps its first migration date.
 */

export const name = '031-b2b-buyers-to-verification';

/**
 * The selection and the changes live in services/b2bVerificationMigration.service.js,
 * shared with the dry run, so what the report shows is what this does.
 */
export async function up({ logger }) {
  const { applyB2bBuyerMigration } =
    await import('../src/services/b2bVerificationMigration.service.js');
  await applyB2bBuyerMigration({ logger });
}
