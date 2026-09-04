import mongoose from 'mongoose';
import User from '../../src/models/User.js';
import SellerProfile from '../../src/models/SellerProfile.js';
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

export async function makeSeller({ user, ...overrides } = {}) {
  const owner = user ?? (await makeSellerUser());
  const id = unique();

  const seller = await SellerProfile.create({
    user: owner._id,
    businessName: `Test Traders ${id}`,
    slug: `test-traders-${id}`,
    sellerType: 'WHOLESALER',
    status: SELLER_STATUS.APPROVED,
    sellingChannels: [CHANNELS.B2C, CHANNELS.B2B],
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
