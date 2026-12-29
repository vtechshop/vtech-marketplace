import EasySplitVendor, {
  EASY_SPLIT_STATUS,
  SUBMITTABLE_STATUSES,
  cashfreeVendorIdFor,
} from '../models/EasySplitVendor.js';
import SellerProfile from '../models/SellerProfile.js';
import User from '../models/User.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { recordAudit } from './auditLog.service.js';
import { fingerprintOf } from './payoutProfile.service.js';
import { maskPan } from './sellerBilling.service.js';
import { getEasySplitClient, VENDOR_OUTCOME } from './easySplit/index.js';
import cashfreeProvider from './payment/providers/cashfree.provider.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import { SELLER_STATUS } from '../constants/status.js';

/**
 * ==========================================================================
 *  EASY SPLIT VENDOR ONBOARDING (Cashfree)
 * ==========================================================================
 *
 * Registers an APPROVED seller as a Cashfree Easy Split vendor, so that a later
 * step can split customer payments to them. Until Cashfree reports the vendor
 * ACTIVE, `activeVendorIdFor` returns null and the seller cannot be named in a
 * split.
 *
 * KYC IS REUSED, NOT RE-ASKED. Business name, PAN, GSTIN, email and phone come
 * from the seller's registration (already reviewed by an administrator). The
 * only new input is the bank account, because the platform never kept the full
 * number: it is collected here, sent to Cashfree in one request, and dropped.
 *
 * ONE SUBMISSION AT A TIME, AND NEVER TWO VENDORS
 *   - The vendor id is derived from the seller id, so a retry names the same
 *     vendor at Cashfree.
 *   - Each submission first READS the vendor: present means update, absent
 *     means create. Cashfree documents no "already exists" answer, so creating
 *     blind and hoping is not an option.
 *   - `lockedAt` is claimed atomically; a second submission while one is in
 *     flight is refused.
 *   - A submission whose answer is lost (timeout) is recorded PENDING and is
 *     settled by the next status check, which reads the vendor back.
 */

const LOCK_TTL_MS = 2 * 60 * 1000;
const HISTORY_LIMIT = 50;

/** Cashfree's vendor word -> ours. Unknown is PENDING, never ACTIVE. */
export function mapGatewayStatus(gatewayStatus) {
  switch (gatewayStatus) {
    case 'ACTIVE':
      return EASY_SPLIT_STATUS.ACTIVE;
    case 'BLOCKED':
    case 'DELETED':
    case 'ACTION_REQUIRED':
    case 'REJECTED':
      return EASY_SPLIT_STATUS.REJECTED;
    default:
      return EASY_SPLIT_STATUS.PENDING;
  }
}

/** Whether this deployment can register vendors at all. */
export function isEnabled() {
  return Boolean(getEasySplitClient());
}

function requireClient() {
  const client = getEasySplitClient();
  if (!client) {
    throw ApiError.serviceUnavailable('Cashfree Easy Split is not enabled on this deployment.');
  }
  return client;
}

/** Cashfree's vendor `name`: letters, digits, spaces and . / - & only. */
function vendorName(text) {
  return String(text ?? '')
    .replace(/[^A-Za-z0-9 ./&-]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 100);
}

function tenDigitPhone(...candidates) {
  for (const candidate of candidates) {
    if (typeof candidate !== 'string') continue;
    let digits = candidate.replace(/\D/g, '');
    if (digits.length === 12 && digits.startsWith('91')) digits = digits.slice(2);
    if (digits.length === 11 && digits.startsWith('0')) digits = digits.slice(1);
    if (/^[6-9]\d{9}$/.test(digits)) return digits;
  }
  return null;
}

function pushHistory(doc, { status, gatewayStatus = null, source, note = null }) {
  doc.history.push({ status, gatewayStatus, source, note: note ? String(note).slice(0, 300) : null, at: new Date() });
  if (doc.history.length > HISTORY_LIMIT) doc.history.splice(0, doc.history.length - HISTORY_LIMIT);
}

/** Move a record to a new state, recording why. Returns whether it changed. */
function applyState(doc, { status, gatewayStatus = doc.gatewayStatus, reason = null, source }) {
  const changed = doc.status !== status || doc.gatewayStatus !== gatewayStatus;
  doc.status = status;
  doc.gatewayStatus = gatewayStatus;
  doc.reason = status === EASY_SPLIT_STATUS.ACTIVE ? null : (reason ? String(reason).slice(0, 300) : null);
  if (status === EASY_SPLIT_STATUS.ACTIVE && !doc.activatedAt) doc.activatedAt = new Date();
  if (status !== EASY_SPLIT_STATUS.ACTIVE) doc.activatedAt = null;
  if (changed) pushHistory(doc, { status, gatewayStatus, source, note: doc.reason });
  return changed;
}

async function ensureRecord(sellerId) {
  await EasySplitVendor.updateOne(
    { seller: sellerId },
    { $setOnInsert: { seller: sellerId, cashfreeVendorId: cashfreeVendorIdFor(sellerId), status: EASY_SPLIT_STATUS.NOT_SUBMITTED } },
    { upsert: true },
  );
  return EasySplitVendor.findOne({ seller: sellerId });
}

/* ========================================================================== *
 * Reads
 * ========================================================================== */

/** The seller's record, created empty on first read. */
export async function getForSeller(sellerId) {
  return ensureRecord(sellerId);
}

/**
 * The Cashfree vendor id to name in a split — ONLY when Cashfree has verified
 * the vendor. Null for every other state, including a missing record.
 */
export async function activeVendorIdFor(sellerId) {
  const doc = await EasySplitVendor.findOne({ seller: sellerId, status: EASY_SPLIT_STATUS.ACTIVE })
    .select('cashfreeVendorId')
    .lean();
  return doc?.cashfreeVendorId ?? null;
}

export async function listForAdmin({ status, page = 1, limit = 20 } = {}) {
  const filter = status ? { status } : {};
  const [items, total] = await Promise.all([
    EasySplitVendor.find(filter)
      .sort({ updatedAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit)
      .populate('seller', 'businessName status'),
    EasySplitVendor.countDocuments(filter),
  ]);
  return { items, total, page, limit };
}

/* ========================================================================== *
 * Submission
 * ========================================================================== */

/**
 * Submit (or resubmit) the seller to Cashfree.
 *
 * @param {object} args
 * @param {object} args.seller          the APPROVED SellerProfile (from requireSellerContext)
 * @param {string} args.accountHolderName
 * @param {string} args.accountNumber   forwarded to Cashfree, never stored or logged
 * @param {string} args.ifsc
 * @param {string} args.actorId
 */
export async function submit({ seller, accountHolderName, accountNumber, ifsc, actorId, req } = {}) {
  const client = requireClient();

  if (!seller || seller.status !== SELLER_STATUS.APPROVED) {
    throw ApiError.forbidden('Only an approved seller can register for Easy Split settlement.');
  }
  if (!/^\d{6,20}$/.test(String(accountNumber ?? ''))) throw ApiError.badRequest('Enter a valid bank account number.');
  const normalisedIfsc = String(ifsc ?? '').trim().toUpperCase();
  if (!/^[A-Z]{4}0[A-Z0-9]{6}$/.test(normalisedIfsc)) throw ApiError.badRequest('Enter a valid IFSC code.');

  // --- KYC from the reviewed registration ----------------------------------
  const user = await User.findById(seller.user).select('email phone').lean();
  const pan = String(seller.panNumber ?? '').toUpperCase();
  if (!/^[A-Z]{5}\d{4}[A-Z]$/.test(pan)) {
    throw ApiError.badRequest('A valid PAN is needed in your seller profile before Easy Split registration.');
  }
  const name = vendorName(seller.businessName);
  if (name.length < 3) throw ApiError.badRequest('Your business name is needed before Easy Split registration.');
  const email = seller.businessEmail || user?.email;
  if (!email) throw ApiError.badRequest('A business email is needed before Easy Split registration.');
  const phone = tenDigitPhone(seller.businessPhone, user?.phone);
  if (!phone) throw ApiError.badRequest('A 10-digit business mobile number is needed before Easy Split registration.');
  const gstin = seller.gstNumber ? String(seller.gstNumber).toUpperCase() : null;
  const accountType = gstin ? 'BUSINESS' : 'INDIVIDUAL';
  const businessType = vendorName(seller.businessType || seller.sellerType || 'Retail').slice(0, 100) || 'Retail';

  const fingerprint = fingerprintOf(accountNumber, normalisedIfsc);

  // The same account registered to a different seller is a fraud signal.
  const sharedWith = await EasySplitVendor.exists({
    fingerprint,
    seller: { $ne: seller._id },
    status: { $in: [EASY_SPLIT_STATUS.PENDING, EASY_SPLIT_STATUS.ACTIVE] },
  });
  if (sharedWith) {
    throw ApiError.conflict('This bank account is already registered to another seller. Contact support.');
  }

  // --- Claim the record: one submission at a time --------------------------
  await ensureRecord(seller._id);
  const now = new Date();
  const doc = await EasySplitVendor.findOneAndUpdate(
    {
      seller: seller._id,
      status: { $in: SUBMITTABLE_STATUSES },
      $or: [{ lockedAt: null }, { lockedAt: { $lt: new Date(now.getTime() - LOCK_TTL_MS) } }],
    },
    { $set: { lockedAt: now } },
    { new: true },
  );

  if (!doc) {
    const current = await EasySplitVendor.findOne({ seller: seller._id }).select('status lockedAt').lean();
    if (current?.status === EASY_SPLIT_STATUS.ACTIVE) {
      throw ApiError.conflict('Your Easy Split registration is already active.');
    }
    if (current?.status === EASY_SPLIT_STATUS.PENDING) {
      throw ApiError.conflict('Your details are already with Cashfree for verification. Check the status instead.');
    }
    throw ApiError.conflict('A submission is already in progress. Try again in a moment.');
  }

  const body = {
    vendor_id: doc.cashfreeVendorId,
    status: 'ACTIVE',
    name,
    email,
    phone,
    verify_account: true,
    dashboard_access: false,
    bank: { account_number: String(accountNumber), account_holder: String(accountHolderName).trim(), ifsc: normalisedIfsc },
    kyc_details: { account_type: accountType, business_type: businessType, pan, ...(gstin ? { gst: gstin } : {}) },
  };

  const before = { status: doc.status, gatewayStatus: doc.gatewayStatus };
  let result;
  try {
    const existing = await client.getVendor(doc.cashfreeVendorId);
    if (existing.outcome === VENDOR_OUTCOME.UNKNOWN) {
      // Nothing was sent; nothing changes. The seller simply tries again.
      throw ApiError.serviceUnavailable('Cashfree could not be reached. Please try again in a few minutes.');
    }
    result = existing.outcome === VENDOR_OUTCOME.FOUND
      ? await client.updateVendor(doc.cashfreeVendorId, body)
      : await client.createVendor(body);
  } catch (error) {
    // No answer was recorded, so the claim is simply released.
    await EasySplitVendor.updateOne({ _id: doc._id }, { $set: { lockedAt: null } });
    if (error instanceof ApiError) throw error;
    logger.error('Easy Split vendor submission failed unexpectedly', { sellerId: String(seller._id), message: error.message });
    throw ApiError.serviceUnavailable('Cashfree could not be reached. Please try again in a few minutes.');
  }

  // --- Record the answer. The account number goes no further than `body`. ---
  const submitted = {
    last4: String(accountNumber).slice(-4),
    ifsc: normalisedIfsc,
    accountHolderName: String(accountHolderName).trim().slice(0, 140),
  };

  if (result.outcome === VENDOR_OUTCOME.REJECTED) {
    applyState(doc, { status: EASY_SPLIT_STATUS.FAILED, gatewayStatus: doc.gatewayStatus, reason: result.message, source: 'SUBMIT' });
  } else {
    // ACCEPTED with Cashfree's word, or UNKNOWN: in flight, settled by a status check.
    doc.bank = submitted;
    doc.fingerprint = fingerprint;
    doc.kyc = { panMasked: maskPan(pan), gstin, accountType, businessType };
    if (result.outcome === VENDOR_OUTCOME.ACCEPTED) {
      const status = mapGatewayStatus(result.status);
      applyState(doc, {
        status,
        gatewayStatus: result.status ?? null,
        reason: status === EASY_SPLIT_STATUS.REJECTED ? result.remarks : null,
        source: 'SUBMIT',
      });
    } else {
      applyState(doc, {
        status: EASY_SPLIT_STATUS.PENDING,
        gatewayStatus: 'UNCONFIRMED',
        reason: 'Waiting for Cashfree to confirm the submission.',
        source: 'SUBMIT',
      });
    }
  }

  doc.submissionCount += 1;
  doc.lastSubmittedAt = new Date();
  doc.lastSubmittedBy = actorId ?? null;
  doc.lockedAt = null;
  await doc.save();

  await recordAudit({
    req,
    actor: actorId,
    seller: seller._id,
    action: AUDIT_ACTIONS.EASY_SPLIT_VENDOR_SUBMITTED,
    resourceType: 'EasySplitVendor',
    resourceId: doc._id,
    // Masked only. Never the account number, never the fingerprint.
    message: `Easy Split details submitted (bank ••••${submitted.last4}); now ${doc.status}`,
    before,
    after: { status: doc.status, gatewayStatus: doc.gatewayStatus, last4: submitted.last4, ifsc: submitted.ifsc },
  }).catch(() => {});

  return doc;
}

/* ========================================================================== *
 * Status checks
 * ========================================================================== */

/**
 * Ask Cashfree what became of the seller's vendor and record it.
 * Safe to repeat: the same answer changes nothing.
 *
 * @returns {Promise<{record: object, checked: boolean}>}
 */
export async function refresh(sellerId, { source = 'SELLER', actorId = null, req } = {}) {
  const client = requireClient();
  const doc = await ensureRecord(sellerId);

  if (doc.status === EASY_SPLIT_STATUS.NOT_SUBMITTED) return { record: doc, checked: false };

  const answer = await client.getVendor(doc.cashfreeVendorId);
  if (answer.outcome === VENDOR_OUTCOME.UNKNOWN) return { record: doc, checked: false };

  const before = { status: doc.status, gatewayStatus: doc.gatewayStatus };
  let changed;
  if (answer.outcome === VENDOR_OUTCOME.NOT_FOUND) {
    changed = applyState(doc, {
      status: EASY_SPLIT_STATUS.FAILED,
      gatewayStatus: null,
      reason:
        doc.status === EASY_SPLIT_STATUS.ACTIVE
          ? 'Cashfree no longer has this vendor registered. Submit your details again.'
          : 'The submission did not reach Cashfree. Submit your details again.',
      source,
    });
  } else {
    const status = mapGatewayStatus(answer.status);
    changed = applyState(doc, {
      status,
      gatewayStatus: answer.status,
      reason: status === EASY_SPLIT_STATUS.REJECTED ? (answer.remarks ?? 'Cashfree needs changes to these details.') : (status === EASY_SPLIT_STATUS.PENDING ? 'Cashfree is verifying your details.' : null),
      source,
    });
  }

  doc.lastCheckedAt = new Date();
  await doc.save();

  if (changed) {
    await recordAudit({
      req,
      actor: actorId,
      seller: doc.seller,
      action: AUDIT_ACTIONS.EASY_SPLIT_VENDOR_STATUS_CHANGED,
      resourceType: 'EasySplitVendor',
      resourceId: doc._id,
      message: `Easy Split vendor ${before.status} -> ${doc.status}`,
      before,
      after: { status: doc.status, gatewayStatus: doc.gatewayStatus },
    }).catch(() => {});
  }

  return { record: doc, checked: true };
}

/**
 * Cashfree's VENDOR_STATUS_UPDATE callback. The signature is checked with the
 * same scheme as payment callbacks; the payload's own status is NOT trusted —
 * it only says which vendor to re-read. (It also carries the full account
 * number, which is never read or stored.)
 */
export async function handleStatusWebhook({ rawBody, headers, body } = {}) {
  if (!cashfreeProvider.verifyWebhookSignature({ rawBody, headers: headers ?? {} })) {
    throw ApiError.unauthorized('Invalid webhook signature');
  }

  const vendorId = body?.data?.merchant_vendor_id;
  if (typeof vendorId !== 'string' || !vendorId) return { processed: false, reason: 'NO_VENDOR' };

  const doc = await EasySplitVendor.findOne({ cashfreeVendorId: vendorId }).select('seller').lean();
  if (!doc) return { processed: false, reason: 'UNKNOWN_VENDOR' };

  if (!getEasySplitClient()) return { processed: false, reason: 'EASY_SPLIT_DISABLED' };

  const { record, checked } = await refresh(doc.seller, { source: 'WEBHOOK' });
  return { processed: checked, reason: checked ? null : 'GATEWAY_UNAVAILABLE', status: record.status };
}

/** Admin: refresh a seller's vendor, by seller id. */
export async function refreshForAdmin(sellerId, { actorId, req } = {}) {
  const exists = await SellerProfile.exists({ _id: sellerId });
  if (!exists) throw ApiError.notFound('Seller not found');
  return refresh(sellerId, { source: 'ADMIN', actorId, req });
}

export const easySplitVendorService = Object.freeze({
  isEnabled,
  getForSeller,
  activeVendorIdFor,
  listForAdmin,
  submit,
  refresh,
  refreshForAdmin,
  handleStatusWebhook,
  mapGatewayStatus,
});

export default easySplitVendorService;
