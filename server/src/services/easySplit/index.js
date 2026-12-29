import env from '../../config/env.js';
import cashfreeVendorsClient, { VENDOR_OUTCOME } from './cashfreeVendors.client.js';

/**
 * Which Easy Split vendor client is in play — decided by the environment,
 * never by a request.
 *
 *   PAYMENT_PROVIDER=cashfree       the real Cashfree client
 *   PAYMENT_PROVIDER=mock (not prod) an in-memory stand-in, so onboarding can
 *                                   be built and tested without credentials
 *   anything else (razorpay)        none: Easy Split is off, and onboarding
 *                                   answers "not enabled" without touching
 *                                   anything Razorpay does
 */

/**
 * In-memory stand-in. A created vendor is reported IN_BENE_CREATION, and ACTIVE
 * on the next read — Cashfree's sandbox activates test vendors on its own a few
 * minutes later; this shortens the wait, nothing more.
 */
function createMockClient() {
  const vendors = new Map();
  return {
    name: 'mock',
    async getVendor(vendorId) {
      const vendor = vendors.get(vendorId);
      if (!vendor) return { outcome: VENDOR_OUTCOME.NOT_FOUND };
      if (vendor.status === 'IN_BENE_CREATION') vendor.status = 'ACTIVE';
      return { outcome: VENDOR_OUTCOME.FOUND, status: vendor.status, remarks: null };
    },
    async createVendor(body) {
      vendors.set(body.vendor_id, { status: 'IN_BENE_CREATION' });
      return { outcome: VENDOR_OUTCOME.ACCEPTED, status: 'IN_BENE_CREATION', remarks: null, vendorId: body.vendor_id };
    },
    async updateVendor(vendorId) {
      vendors.set(vendorId, { status: 'IN_BENE_CREATION' });
      return { outcome: VENDOR_OUTCOME.ACCEPTED, status: 'IN_BENE_CREATION', remarks: null, vendorId };
    },
  };
}

let mockClient = null;
let override = null;

export function getEasySplitClient() {
  if (override === false) return null;
  if (override) return override;
  if (env.PAYMENT_PROVIDER === 'cashfree') return cashfreeVendorsClient;
  if (env.PAYMENT_PROVIDER === 'mock' && !env.isProduction) {
    mockClient ??= createMockClient();
    return mockClient;
  }
  return null;
}

/**
 * Tests only: substitute a client, `false` for "Easy Split disabled" (as on a
 * Razorpay deployment), or `null` to restore the configured one.
 */
export function replaceEasySplitClientForTests(client) {
  if (!env.isTest) throw new Error('replaceEasySplitClientForTests is for tests only');
  override = client;
}

export { VENDOR_OUTCOME };
