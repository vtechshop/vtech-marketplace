/**
 * Annual vendor platform fee — the indexes of the two new collections, and an
 * empty fee account for every approved seller.
 *
 *   VendorPlatformFee   one_fee_account_per_seller (unique), paidThrough
 *   PlatformFeePayment  one_fee_attempt_per_idempotency_key (unique),
 *                       one_fee_payment_per_real_provider_id (unique, partial),
 *                       one_open_fee_attempt_per_seller (unique, partial),
 *                       one_applied_fee_per_period (unique, partial on PAID
 *                       with a dated periodFrom), and the listing indexes
 *
 * An earlier build of this feature declared `one_paid_fee_per_period`
 * (partial on PAID only). Development databases built it on boot
 * (`autoIndex`); it is dropped here before the new one is built, because it
 * makes a duplicate capture left PAID block every later capture.
 *
 * The unique indexes are what stop one period being bought twice and two tabs
 * opening two gateway sessions, so this must run BEFORE the
 * `vendorPlatformFee` switch is turned on anywhere `autoIndex` is off
 * (production). The switch refuses to turn on in production until it has.
 *
 * The accounts it creates have `paidThrough` and `firstDueAt` null. Nobody is
 * lapsed by this migration: a seller who never paid is only due once an admin
 * sets the first due date in the fee settings. A second run creates nothing
 * (`$setOnInsert` on a unique seller key).
 *
 * NOT RUN IN PRODUCTION. Needs the owner's go-ahead, like 038 to 041.
 */

export const name = '042-vendor-platform-fee';

export async function up({ logger }) {
  const { default: VendorPlatformFee } = await import('../src/models/VendorPlatformFee.js');
  const { default: PlatformFeePayment, LEGACY_PERIOD_INDEX } = await import('../src/models/PlatformFeePayment.js');
  const { default: SellerProfile } = await import('../src/models/SellerProfile.js');
  const { SELLER_STATUS } = await import('../src/constants/status.js');

  const existing = await PlatformFeePayment.collection.indexes().catch(() => []);
  if (existing.some((index) => index.name === LEGACY_PERIOD_INDEX)) {
    await PlatformFeePayment.collection.dropIndex(LEGACY_PERIOD_INDEX);
    logger.info('Index dropped: PlatformFeePayment', { name: LEGACY_PERIOD_INDEX });
  }

  for (const [label, Model] of [
    ['VendorPlatformFee', VendorPlatformFee],
    ['PlatformFeePayment', PlatformFeePayment],
  ]) {
    await Model.createIndexes();
    const built = await Model.collection.indexes();
    logger.info(`Indexes ensured: ${label}`, { names: built.map((index) => index.name) });
  }

  let created = 0;
  const cursor = SellerProfile.find({ status: SELLER_STATUS.APPROVED })
    .select('_id')
    .lean()
    .cursor();
  for await (const seller of cursor) {
    const result = await VendorPlatformFee.updateOne(
      { seller: seller._id },
      { $setOnInsert: { seller: seller._id, paidThrough: null, firstDueAt: null } },
      { upsert: true },
    );
    if (result.upsertedCount) created += 1;
  }
  logger.info('Vendor fee accounts ensured for approved sellers', { created });
}
