import Store from '../../src/models/Store.js';
import Product from '../../src/models/Product.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';
import { makeProduct, b2cConfig } from './factories.js';

/**
 * SaaS S6a. A store opens only when it is ready: a logo, a contact email and a
 * product on sale (store.service.js `publishReadiness`). Tests about something
 * else (pages, handles, moderation) open stores through this, so they keep
 * testing what they test.
 *
 * Only what is MISSING is filled in: a logo or email the test set is kept. The
 * product on sale is temporary: it is removed once the store is open (the
 * check runs only when the store opens), so the test's own product lists are
 * exactly what it made.
 */

export const READY_LOGO = Object.freeze({
  publicId: 'test/stores/ready-logo',
  url: 'https://cdn.test/stores/ready-logo.png',
});
export const READY_EMAIL = 'ready-store@example.com';

/** Give the seller's store a logo and an email, unless it already has them. */
export async function fillStoreBasics(sellerId) {
  await Store.updateOne(
    { seller: sellerId, 'branding.logo': null },
    { $set: { 'branding.logo': READY_LOGO } },
  );
  await Store.updateOne(
    { seller: sellerId, 'contact.email': null },
    { $set: { 'contact.email': READY_EMAIL } },
  );
}

/**
 * Run `open` (the request that opens the store) with the readiness checks
 * satisfied, then take the temporary product away. Returns what `open` returns.
 */
export async function withStoreReady(seller, open) {
  await fillStoreBasics(seller._id);
  const temporary = await makeProduct({
    seller,
    name: 'Readiness product (temporary)',
    slug: null,
    channels: [CHANNELS.B2C],
    b2c: b2cConfig({
      mrp: toMinor('100.00'),
      retailPrice: toMinor('90.00'),
      offerPrice: undefined,
    }),
  });
  temporary.status = PRODUCT_STATUS.PUBLISHED;
  temporary.publishedAt = new Date();
  await temporary.save();
  try {
    return await open();
  } finally {
    await Product.deleteOne({ _id: temporary._id });
  }
}
