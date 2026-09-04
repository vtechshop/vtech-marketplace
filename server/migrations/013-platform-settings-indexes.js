/**
 * Phase J — the Super Admin control plane: PlatformSetting.
 *
 * ONE INDEX, AND IT ENFORCES THE SINGLETON
 * ----------------------------------------
 *
 *   key_1   unique { key }
 *     PlatformSetting is a SINGLETON keyed `'platform'`. `PlatformSetting.current()`
 *     upserts on that key, and two processes starting at the same moment — two
 *     app instances booting, or a request arriving during a deploy — would both
 *     find nothing and both insert. The unique index makes the second one fail
 *     at the database rather than leaving two settings documents behind, one of
 *     which every subsequent read would silently ignore.
 *
 *     Two settings rows is not a cosmetic problem: whichever one the maintenance
 *     check happens to read decides whether the platform is up.
 *
 * NOTHING IS ADDED FOR THE DASHBOARD
 * ----------------------------------
 * `adminDashboard.service.js` runs about thirty counts, and every one of them
 * matches an index that already exists for the domain's own queries —
 * `Order { status, paymentStatus, createdAt }` from 004, `SellerProfile { status }`
 * from 005, `SponsoredCampaign { status, submittedAt }` from 012, and so on. A
 * count is not a reason to add an index; a query pattern nothing else has is,
 * and the dashboard has none.
 *
 * THE AUDIT EXPLORER
 * ------------------
 * Likewise nothing new. `auditLogService.search()` filters on `actor`, `action`,
 * `resourceType`/`resourceId` and a `createdAt` range, all of which 001 already
 * covers — that collection was indexed for exactly this read when it was
 * created, because an audit log nobody can query is a write-only file.
 */

export const name = '013-platform-settings-indexes';

export async function up({ logger }) {
  const { default: PlatformSetting } = await import('../src/models/PlatformSetting.js');

  const dropped = await PlatformSetting.syncIndexes();
  const built = await PlatformSetting.collection.indexes();

  logger.info('Indexes synced: PlatformSetting', {
    dropped: Array.isArray(dropped) ? dropped.length : 0,
    names: built.map((index) => index.name),
  });
}
