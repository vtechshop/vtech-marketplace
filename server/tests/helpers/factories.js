import mongoose from 'mongoose';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import SellerDocument from '../../src/models/SellerDocument.js';
import Product from '../../src/models/Product.js';
import { ROLES } from '../../src/constants/roles.js';
import { CHANNELS, SELLER_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';

/**
 * Test data builders.
 *
 * Each takes overrides so a spec states only what it cares about. Keeping the
 * valid baseline here means a schema change breaks one file, not forty.
 */

let counter = 0;
const unique = () => {
  counter += 1;
  return `${Date.now().toString(36)}${counter}`;
};

/**
 * Everything verification now requires, so a spec about the REVIEW flow does
 * not have to restate the checklist.
 *
 * `POST /vendor/verification/submit` refuses until all five mandatory items are
 * present: full name, email, phone, GST (number + certificate) and PAN (number
 * + card). Most specs here care about what happens AFTER a submission — the
 * queue, a decision, a suspension — and had to be taught the entry condition
 * when it tightened. Teaching it once, here, is why they each needed one line
 * rather than five.
 *
 * Documents are created only if that type is MISSING, so a spec that uploaded
 * its own GST certificate keeps the one it made and its document counts do not
 * move.
 */
export async function satisfyVerification(sellerId, userId, overrides = {}) {
  await SellerProfile.updateOne(
    { _id: sellerId },
    {
      $set: {
        contactPerson: 'Test Contact',
        businessEmail: `contact.${unique()}@example.test`,
        businessPhone: '+919876543210',
        gstNumber: '27AAPFU0939F1ZV',
        panNumber: 'AAPFU0939F',
        ...overrides,
      },
    },
  );

  for (const type of ['GST_CERTIFICATE', 'PAN_CARD']) {
    // eslint-disable-next-line no-await-in-loop
    const existing = await SellerDocument.findOne({ seller: sellerId, type, deletedAt: null });
    if (existing) continue;

    // eslint-disable-next-line no-await-in-loop
    await SellerDocument.create({
      seller: sellerId,
      uploadedBy: userId,
      type,
      storage: { publicId: `test/${new mongoose.Types.ObjectId()}`, resourceType: 'image' },
    });
  }

  return SellerProfile.findById(sellerId);
}

/** The same, for a spec that holds a user rather than a seller id. */
export async function satisfyVerificationForUser(userId) {
  const seller = await SellerProfile.findOne({ user: userId });
  if (!seller) throw new Error('satisfyVerificationForUser: that user has no seller profile');
  return satisfyVerification(seller._id, userId);
}

export async function makeUser(overrides = {}) {
  const id = unique();
  return User.create({
    firstName: 'Test',
    lastName: 'User',
    email: `user.${id}@example.test`,
    password: 'TestPassword123',
    roles: [ROLES.CUSTOMER],
    ...overrides,
  });
}

export async function makeSellerUser(overrides = {}) {
  return makeUser({ roles: [ROLES.VENDOR], ...overrides });
}

/**
 * The seller profile for a user, created if absent and UPDATED if present.
 *
 * ONE USER, ONE SELLER PROFILE — `SellerProfile.user` is a unique index, and
 * this factory has to respect that rather than discover it as a duplicate-key
 * error halfway through a suite.
 *
 * It matters now because `registerAndLogin({ role: VENDOR })` goes through the
 * real `POST /vendor/register`, which leaves a PENDING profile behind. A test
 * that then wants an APPROVED or SUSPENDED seller is adjusting that profile,
 * not adding a second one. Creating unconditionally would either throw or, on a
 * collection without the index, quietly give one account two identities — which
 * is the exact architecture rule this file exists to uphold.
 */
export async function makeSeller({ user, ...overrides } = {}) {
  const owner = user ?? (await makeSellerUser());
  const id = unique();

  /**
   * The same seller either way.
   *
   * `makeSeller({ user })` has always meant "this account is an APPROVED seller
   * trading on both channels", and a hundred call sites rely on that. So the
   * defaults are applied whether the row is being created or adjusted —
   * updating only the caller's overrides would leave a profile that
   * `/vendor/register` had just created sitting at PENDING, and every test that
   * asked for a seller would get one that cannot trade.
   *
   * Identity stays put: an existing profile keeps the business name and slug it
   * registered with unless the caller says otherwise, because `slug` is unique
   * and rewriting it churns an index for no reason.
   */
  const defaults = {
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: [CHANNELS.B2C, CHANNELS.B2B],
  };

  const existing = await SellerProfile.findOne({ user: owner._id });

  if (existing) {
    Object.assign(existing, defaults, overrides);
    await existing.save();
    return { seller: existing, user: owner };
  }

  const seller = await SellerProfile.create({
    user: owner._id,
    businessName: `Test Traders ${id}`,
    slug: `test-traders-${id}`,
    ...defaults,
    ...overrides,
  });

  return { seller, user: owner };
}

/** A valid B2C configuration. Amounts given in rupees, stored as paise. */
export function b2cConfig(overrides = {}) {
  return {
    mrp: toMinor('299.00'),
    retailPrice: toMinor('249.00'),
    offerPrice: toMinor('229.00'),
    taxRateBasisPoints: 1800,
    minimumOrderQuantity: 1,
    unit: 'piece',
    deliveryAvailable: true,
    deliveryChargeMinor: toMinor('40.00'),
    estimatedDeliveryDays: 4,
    returnAvailable: true,
    returnWindowDays: 7,
    ...overrides,
  };
}

/** A valid B2B configuration with the spec's §12 example tier table. */
export function b2bConfig(overrides = {}) {
  return {
    wholesalePrice: toMinor('210.00'),
    moq: 50,
    moqUnit: 'piece',
    tierPrices: [
      { minQuantity: 50, maxQuantity: 99, unitPrice: toMinor('210.00') },
      { minQuantity: 100, maxQuantity: 499, unitPrice: toMinor('195.00') },
      { minQuantity: 500, maxQuantity: null, unitPrice: toMinor('180.00') },
    ],
    leadTimeDays: 15,
    readyStock: true,
    rfqEnabled: true,
    negotiationEnabled: true,
    chatEnabled: true,
    ...overrides,
  };
}

export async function makeProduct({ seller, channels, b2c, b2b, ...overrides } = {}) {
  const owner = seller ?? (await makeSeller()).seller;
  const id = unique();
  const activeChannels = channels ?? [CHANNELS.B2C];

  const doc = {
    seller: owner._id,
    name: `Test Product ${id}`,
    slug: `test-product-${id}`,
    sku: `SKU-${id.toUpperCase()}`,
    category: new mongoose.Types.ObjectId(),
    description: 'A product created by the test factory.',
    channels: activeChannels,
    ...overrides,
  };

  if (activeChannels.includes(CHANNELS.B2C)) doc.b2c = b2c ?? b2cConfig();
  if (activeChannels.includes(CHANNELS.B2B)) doc.b2b = b2b ?? b2bConfig();

  return Product.create(doc);
}

/** A valid address payload. Overrides win. */
export function addressInput(overrides = {}) {
  return {
    label: 'Home',
    type: 'HOME',
    recipientName: 'Test Recipient',
    recipientPhone: '+91 98765 43210',
    line1: '12 Example Street',
    city: 'Chennai',
    state: 'Tamil Nadu',
    country: 'India',
    pincode: '600001',
    ...overrides,
  };
}

/**
 * Where an RFQ's goods go — required on every new request (city, a state from
 * the list, a 6-digit PIN code). Overrides win.
 */
export function rfqDelivery(overrides = {}) {
  return { city: 'Chennai', state: 'Tamil Nadu', pincode: '600001', ...overrides };
}

export async function makeAddress({ user, ...overrides } = {}) {
  const { default: Address } = await import('../../src/models/Address.js');
  const owner = user ?? (await makeUser());
  const doc = await Address.create({ ...addressInput(overrides), user: owner._id });
  return { address: doc, user: owner };
}

/** Minimal fake Express request for middleware specs. */
export function fakeRequest({ auth, params = {}, seller, ...rest } = {}) {
  return {
    auth,
    params,
    seller,
    sellerId: seller?._id?.toString(),
    ip: '203.0.113.10',
    id: 'test-request-id',
    get: () => 'vitest',
    ...rest,
  };
}

/** Runs a middleware and resolves with the error it passed to next(), if any. */
export function runMiddleware(middleware, req) {
  return new Promise((resolve) => {
    const res = {};
    middleware(req, res, (error) => resolve(error ?? null));
  });
}
