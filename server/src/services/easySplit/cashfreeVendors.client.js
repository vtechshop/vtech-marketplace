import { providerRequest, providerFailureMessage, CALL_OUTCOME } from '../providerHttp.js';
import { cashfreeBaseUrl, cashfreeHeaders, cashfreeScrub } from '../payment/providers/cashfree.provider.js';

/**
 * ==========================================================================
 *  CASHFREE EASY SPLIT — vendor registration client
 * ==========================================================================
 *
 *   GET   /easy-split/vendors/{vendor_id}   read a vendor (and whether it exists)
 *   POST  /easy-split/vendors               create a vendor
 *   PATCH /easy-split/vendors/{vendor_id}   correct a vendor's details
 *
 * Every answer is reduced to `{ outcome, status?, remarks?, message? }`:
 *
 *   FOUND / ACCEPTED   Cashfree answered; `status` is ITS word for the vendor
 *   NOT_FOUND          Cashfree has no vendor by that id
 *   REJECTED           Cashfree refused the request (a 4xx); `message` says why
 *   UNKNOWN            no answer we can trust (timeout, outage, unreadable)
 *
 * NOTHING ELSE IS READ FROM A RESPONSE. Cashfree's vendor entity echoes the
 * full bank account number back; this client never returns it, and
 * `providerHttp` never logs a body.
 *
 * ⚠ Written against Cashfree's published API; not yet run against its sandbox.
 * Cashfree documents no "already exists" answer for create, which is why the
 * service always READS the vendor first and creates only when it is absent.
 */

export const VENDOR_OUTCOME = Object.freeze({
  FOUND: 'FOUND',
  NOT_FOUND: 'NOT_FOUND',
  ACCEPTED: 'ACCEPTED',
  REJECTED: 'REJECTED',
  UNKNOWN: 'UNKNOWN',
});

const TIMEOUT_MS = 15_000;

const vendorUrl = (vendorId) => `${cashfreeBaseUrl()}/easy-split/vendors/${encodeURIComponent(vendorId)}`;

/** Only the two fields this system uses, bounded. */
function summary(body) {
  return {
    status: typeof body?.status === 'string' ? body.status.slice(0, 60) : null,
    remarks: cashfreeScrub(typeof body?.remarks === 'string' ? body.remarks : null),
  };
}

function rejection(response, fallback) {
  return {
    outcome: VENDOR_OUTCOME.REJECTED,
    message: cashfreeScrub(providerFailureMessage(response.body, fallback)) ?? fallback,
  };
}

/** Cashfree answers an unknown vendor with 404, or a 400 "vendor does not exist". */
function isNotFound(response) {
  if (response.status === 404) return true;
  const message = String(response.body?.message ?? '');
  return response.status === 400 && /vendor does not exist|vendor not found/i.test(message);
}

export async function getVendor(vendorId) {
  const response = await providerRequest({
    url: vendorUrl(vendorId),
    headers: cashfreeHeaders(),
    provider: 'cashfree',
    operation: 'easySplit.getVendor',
    timeoutMs: TIMEOUT_MS,
  });

  if (response.outcome === CALL_OUTCOME.SUCCESS) {
    const result = summary(response.body);
    // An answer without a status is not an answer.
    return result.status ? { outcome: VENDOR_OUTCOME.FOUND, ...result } : { outcome: VENDOR_OUTCOME.UNKNOWN };
  }
  if (isNotFound(response)) return { outcome: VENDOR_OUTCOME.NOT_FOUND };
  return { outcome: VENDOR_OUTCOME.UNKNOWN };
}

async function write({ url, method, body, operation, vendorId }) {
  const response = await providerRequest({
    url,
    method,
    headers: cashfreeHeaders(),
    body,
    provider: 'cashfree',
    operation,
    timeoutMs: TIMEOUT_MS,
    // Never retried here: an unknown answer is settled by reading the vendor back.
    attempts: 1,
  });

  if (response.outcome === CALL_OUTCOME.SUCCESS) {
    const result = summary(response.body);
    return { outcome: VENDOR_OUTCOME.ACCEPTED, ...result, status: result.status ?? null, vendorId };
  }
  if (response.outcome === CALL_OUTCOME.PERMANENT) {
    return rejection(response, 'Cashfree did not accept these vendor details.');
  }
  return { outcome: VENDOR_OUTCOME.UNKNOWN };
}

/** @param {object} vendor  the full Cashfree create-vendor body (built by the service) */
export function createVendor(vendor) {
  return write({
    url: `${cashfreeBaseUrl()}/easy-split/vendors`,
    method: 'POST',
    body: vendor,
    operation: 'easySplit.createVendor',
    vendorId: vendor.vendor_id,
  });
}

/** Resubmission: the same fields, without the id in the body. */
export function updateVendor(vendorId, vendor) {
  const { vendor_id: _ignored, ...fields } = vendor;
  return write({ url: vendorUrl(vendorId), method: 'PATCH', body: fields, operation: 'easySplit.updateVendor', vendorId });
}

export const cashfreeVendorsClient = Object.freeze({ name: 'cashfree', getVendor, createVendor, updateVendor });

export default cashfreeVendorsClient;
