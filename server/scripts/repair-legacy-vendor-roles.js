/**
 * Gives accounts that signed up as VENDOR the CUSTOMER role every seller now starts with.
 *
 *   node scripts/repair-legacy-vendor-roles.js            report only (the default)
 *   node scripts/repair-legacy-vendor-roles.js --apply    add CUSTOMER to those accounts
 *
 * ---------------------------------------------------------------------------
 * WHICH ACCOUNTS, AND WHY THEY EXIST
 * ---------------------------------------------------------------------------
 * Until 1898eb3 (2026-09-07) VENDOR could be chosen on the public signup form.
 * An account made that way never received the CUSTOMER role a signup gets by
 * default, so it holds none of the buying permissions — ORDER_READ_OWN,
 * PAYMENT_READ_OWN, PAYMENT_INITIATE — and the orders page answers it 403
 * ("You do not have permission to perform this action").
 *
 * That cannot happen any more. Signup refuses VENDOR, and the only way to the
 * role is `POST /vendor/register`, which `$addToSet`s it onto an account that
 * already holds the role it signed up with. CUSTOMER is what the signup would
 * grant today.
 *
 * HOW THEY ARE RECOGNISED
 *   1. The first role is VENDOR. Registration writes `roles: [role]`, and the
 *      other self-service grants (seller registration, joining the affiliate
 *      programme) `$addToSet` onto the END of the array, so the first role is
 *      the one the account signed up with — `["VENDOR", "AFFILIATE"]` is still
 *      one of these.
 *   2. It does not hold CUSTOMER.
 *   3. No administrator has set its roles. `PATCH /admin/users/:userId/roles`
 *      writes a complete set in whatever order it was given, so there a first
 *      role of VENDOR is a decision, not the old signup form. Such a decision
 *      is recorded as USER_ROLES_CHANGED carrying the new set in `after.roles`.
 *      (Revoking sessions is logged under the same action with no `after`; it
 *      decides nothing about roles and does not exclude an account.)
 *
 * ---------------------------------------------------------------------------
 * WHAT IT DELIBERATELY DOES NOT DO
 * ---------------------------------------------------------------------------
 *   - touch an account whose first role is anything else. `["AFFILIATE",
 *     "VENDOR"]` — an affiliate who then started selling — is a legitimate
 *     current state and it is not this script's to change.
 *   - override an administrator's role decision, whatever it was.
 *   - remove VENDOR, or create, edit or approve a SellerProfile. Seller identity
 *     is the profile, and its status stays exactly what an administrator made it.
 *   - change a password, a token version or a session. Permissions are resolved
 *     from the stored roles on every request, so nothing needs re-issuing.
 *   - write to an account whose roles changed after they were read: each write
 *     is pinned to the exact role array the report showed.
 *   - write anything without `--apply`.
 */

import { pathToFileURL } from 'node:url';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import User from '../src/models/User.js';
import AuditLog, { AUDIT_ACTIONS } from '../src/models/AuditLog.js';
import { ROLES } from '../src/constants/roles.js';

/** Signed up as VENDOR, and never given CUSTOMER. */
const LEGACY_FILTER = Object.freeze({
  'roles.0': ROLES.VENDOR,
  roles: { $nin: [ROLES.CUSTOMER] },
});

export async function findLegacyVendorAccounts() {
  const candidates = await User.find(LEGACY_FILTER)
    .select('email roles createdAt')
    .sort({ createdAt: 1 })
    .lean();
  if (candidates.length === 0) return candidates;

  const decidedByAdmin = await AuditLog.distinct('resourceId', {
    action: AUDIT_ACTIONS.USER_ROLES_CHANGED,
    resourceType: 'User',
    resourceId: { $in: candidates.map((account) => account._id) },
    'after.roles': { $exists: true },
  });
  const decided = new Set(decidedByAdmin.map(String));

  return candidates.filter((account) => !decided.has(String(account._id)));
}

/** Report, and with `apply`, repair. */
export async function repairLegacyVendorRoles({ apply = false } = {}) {
  const accounts = await findLegacyVendorAccounts();

  if (!apply || accounts.length === 0) {
    return { apply, matched: accounts.length, modified: 0, accounts };
  }

  const result = await User.bulkWrite(
    accounts.map((account) => ({
      updateOne: {
        filter: { _id: account._id, roles: account.roles },
        update: { $addToSet: { roles: ROLES.CUSTOMER } },
      },
    })),
  );

  return { apply, matched: accounts.length, modified: result.modifiedCount, accounts };
}

async function main() {
  const apply = process.argv.includes('--apply');

  await connectDatabase();
  try {
    const { matched, modified, accounts } = await repairLegacyVendorRoles({ apply });

    console.log(
      JSON.stringify({
        action: 'LEGACY_VENDOR_ROLE_REPAIR',
        apply,
        matched,
        modified,
        at: new Date().toISOString(),
      }),
    );
    for (const account of accounts) {
      console.log(
        `  ${account.email}  roles ${JSON.stringify(account.roles)}  created ${new Date(account.createdAt).toISOString()}`,
      );
    }
    if (!apply && matched > 0) {
      console.log('Report only — nothing was changed. Run again with --apply to add CUSTOMER to these accounts.');
    }
  } finally {
    await disconnectDatabase();
  }
}

// Importable by the tests without touching a database.
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error('Failed:', error.message);
    process.exit(1);
  });
}
