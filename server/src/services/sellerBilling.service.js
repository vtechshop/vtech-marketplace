import SellerProfile from '../models/SellerProfile.js';
import Invoice from '../models/Invoice.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { recordAudit } from './auditLog.service.js';
import { requireByUser } from './seller.service.js';
import {
  FOLDERS,
  VISIBILITY,
  uploadAsset,
  deleteAsset,
  signPrivateUrl,
  isAssetInFolder,
} from '../config/storage.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  SELLER BILLING & INVOICE DETAILS
 * ==========================================================================
 *
 * What a seller wants printed on their invoices: a legal name, a billing
 * address, invoice contact details, and optionally a logo and a signature. It
 * is kept apart from the registration on the same profile, which serves
 * onboarding and verification and is not changed by anything here.
 *
 * GSTIN AND PAN ARE NOT EDITABLE HERE. They are shown, read-only, from the
 * registration: an invoice carries the GSTIN the seller registered, so a tax
 * number changes only through the profile and its verification.
 *
 * THE SELLER IS ALWAYS THE SIGNED-IN ONE. Every function takes the session's
 * user id and finds that user's own profile; none takes a seller id from a
 * request. The admin view is the one exception, and it only reads.
 *
 * INVOICES KEEP THEIR OWN COPY. An invoice copies these details when it is
 * issued (`invoice.service.js`), so a later edit never changes an issued
 * invoice. For the same reason an old logo or signature file is deleted only
 * when no invoice refers to it — see `retireImage`.
 */

const MB = 1024 * 1024;

export const BILLING_IMAGES = Object.freeze({
  logo: {
    folder: FOLDERS.SELLER_PUBLIC,
    visibility: VISIBILITY.PUBLIC,
    label: 'Logo',
    maxBytes: 2 * MB,
    action: AUDIT_ACTIONS.SELLER_BILLING_LOGO_CHANGED,
    snapshotPath: 'sellerSnapshot.logo.publicId',
  },
  signature: {
    folder: FOLDERS.SELLER_SIGNATURES,
    visibility: VISIBILITY.PRIVATE,
    label: 'Signature',
    maxBytes: 1 * MB,
    action: AUDIT_ACTIONS.SELLER_BILLING_SIGNATURE_CHANGED,
    snapshotPath: 'sellerSnapshot.signature.publicId',
  },
});

/** How long a signature preview link works. Never a lasting URL. */
export const SIGNATURE_PREVIEW_SECONDS = 300;

/** "XXXXXX234F" — enough to recognise a PAN, not enough to use one. */
export function maskPan(pan) {
  if (!pan) return null;
  const value = String(pan);
  return `${'X'.repeat(Math.max(value.length - 4, 0))}${value.slice(-4)}`;
}

const plain = (doc) => (doc && typeof doc.toObject === 'function' ? doc.toObject() : doc ?? null);

function isComplete(details) {
  const address = details?.address;
  return Boolean(
    details?.legalBusinessName &&
      address?.line1 &&
      address?.city &&
      address?.state &&
      address?.pincode &&
      details.invoiceEmail &&
      details.invoicePhone,
  );
}

function addressView(address) {
  if (!address) return null;
  return {
    line1: address.line1 ?? null,
    line2: address.line2 ?? null,
    city: address.city ?? null,
    state: address.state ?? null,
    country: address.country ?? null,
    pincode: address.pincode ?? null,
  };
}

function imageView(image, kind) {
  if (!image?.publicId) return null;
  const shape = { width: image.width ?? null, height: image.height ?? null, format: image.format ?? null };
  if (kind === 'logo') return { url: image.url ?? null, ...shape };

  // The signature: a short-lived link to look at it, never the stored handle or a lasting URL.
  let previewUrl = null;
  try {
    previewUrl = signPrivateUrl(image.publicId, {
      format: image.format ?? null,
      ttlSeconds: SIGNATURE_PREVIEW_SECONDS,
    });
  } catch {
    previewUrl = null;
  }
  return { present: true, previewUrl, previewExpiresInSeconds: SIGNATURE_PREVIEW_SECONDS, ...shape };
}

/**
 * The billing details as a client sees them.
 *
 * `maskTax` is for the admin view: the PAN is masked there. The seller sees
 * their own PAN, as their own profile already shows it.
 */
export function toBillingView(seller, { maskTax = false } = {}) {
  const details = seller.billingDetails ?? null;
  return {
    billingDetails: details
      ? {
          legalBusinessName: details.legalBusinessName ?? null,
          address: addressView(details.address),
          invoiceEmail: details.invoiceEmail ?? null,
          invoicePhone: details.invoicePhone ?? null,
          authorizedSignatoryName: details.authorizedSignatoryName ?? null,
          logo: imageView(details.logo, 'logo'),
          signature: imageView(details.signature, 'signature'),
          updatedAt: details.updatedAt ?? null,
        }
      : null,
    complete: isComplete(details),
    /** Read-only: these come from the registration and change only there. */
    registration: {
      businessName: seller.businessName,
      gstNumber: seller.gstNumber || null,
      panNumber: maskTax ? maskPan(seller.panNumber) : seller.panNumber || null,
      status: seller.status,
    },
  };
}

/**
 * What the audit log records of the billing details.
 *
 * No URL, and no PAN — there is none here. The signature is recorded by its
 * storage id under a key the log's own redaction does not swallow, so a change
 * of signature stays visible in the history without exposing the image.
 */
function auditView(details) {
  if (!details) return null;
  return {
    legalBusinessName: details.legalBusinessName ?? null,
    address: addressView(details.address),
    invoiceEmail: details.invoiceEmail ?? null,
    invoicePhone: details.invoicePhone ?? null,
    authorizedSignatoryName: details.authorizedSignatoryName ?? null,
    logoId: details.logo?.publicId ?? null,
    signatoryImageId: details.signature?.publicId ?? null,
  };
}

/* ========================================================================== *
 * Reading
 * ========================================================================== */

export async function getForOwner(userId) {
  const seller = await requireByUser(userId);
  return toBillingView(seller);
}

/** Admin, read-only. PAN masked; the signature only ever as a short-lived preview. */
export async function getForAdmin(sellerId) {
  const seller = await SellerProfile.findById(sellerId);
  if (!seller) throw ApiError.notFound('Seller not found');
  return toBillingView(seller, { maskTax: true });
}

/* ========================================================================== *
 * Writing — the signed-in seller's own profile only
 * ========================================================================== */

export async function updateDetails(userId, input, { req } = {}) {
  const seller = await requireByUser(userId);
  const existing = plain(seller.billingDetails) ?? {};
  const before = auditView(existing);

  seller.billingDetails = {
    ...existing,
    legalBusinessName: input.legalBusinessName,
    address: input.address,
    invoiceEmail: input.invoiceEmail,
    invoicePhone: input.invoicePhone,
    authorizedSignatoryName: input.authorizedSignatoryName ?? null,
    updatedAt: new Date(),
  };
  await seller.save();

  await recordAudit({
    req,
    actor: userId,
    seller: seller._id,
    action: AUDIT_ACTIONS.SELLER_BILLING_UPDATED,
    resourceType: 'SellerProfile',
    resourceId: seller._id,
    before,
    after: auditView(plain(seller.billingDetails)),
  });

  return toBillingView(seller);
}

/** Remove an upload that never made it onto the profile. Best effort, and only from its own folder. */
async function discardUpload(publicId, spec) {
  if (!isAssetInFolder(publicId, spec.folder)) return;
  try {
    await deleteAsset(publicId, { resourceType: 'image', visibility: spec.visibility });
  } catch (error) {
    logger.warn('Could not remove an unused billing image', { folder: spec.folder, message: error.message });
  }
}

/**
 * A replaced or removed image is deleted only when nothing still needs it.
 *
 * An issued invoice keeps the storage id of the logo and signature it was
 * issued with and draws them from storage each time it is rendered, so a file
 * an invoice refers to is KEPT. Only a file in its own billing folder is ever
 * considered — never a product image or any other asset.
 */
async function retireImage(previous, spec) {
  if (!previous?.publicId || !isAssetInFolder(previous.publicId, spec.folder)) return;
  const referenced = await Invoice.exists({ [spec.snapshotPath]: previous.publicId });
  if (referenced) return;
  await discardUpload(previous.publicId, spec);
}

export async function replaceImage(userId, kind, file, { req } = {}) {
  const spec = BILLING_IMAGES[kind];
  if (!spec) throw ApiError.notFound('Unknown billing image');
  if (!file?.buffer) {
    throw ApiError.validation('No image was sent', [{ field: 'file', message: `Choose a ${spec.label.toLowerCase()} image to upload` }]);
  }

  const seller = await requireByUser(userId);
  const existing = plain(seller.billingDetails) ?? {};
  const previous = existing[kind] ?? null;

  const uploaded = await uploadAsset(file.buffer, {
    folder: spec.folder,
    visibility: spec.visibility,
    resourceType: 'image',
    filename: file.originalname,
  });

  if (!isAssetInFolder(uploaded.publicId, spec.folder)) {
    await discardUpload(uploaded.publicId, spec);
    throw ApiError.internal('The image was not stored where it should be.');
  }

  try {
    seller.billingDetails = {
      ...existing,
      [kind]: {
        publicId: uploaded.publicId,
        // A private signature keeps no URL at all.
        url: spec.visibility === VISIBILITY.PUBLIC ? uploaded.url ?? null : null,
        width: uploaded.width ?? null,
        height: uploaded.height ?? null,
        format: uploaded.format ?? null,
        bytes: uploaded.bytes ?? null,
      },
      updatedAt: new Date(),
    };
    await seller.save();
  } catch (error) {
    await discardUpload(uploaded.publicId, spec);
    throw error;
  }

  await recordAudit({
    req,
    actor: userId,
    seller: seller._id,
    action: spec.action,
    resourceType: 'SellerProfile',
    resourceId: seller._id,
    before: auditView(existing),
    after: auditView(plain(seller.billingDetails)),
    message: `${spec.label} ${previous ? 'replaced' : 'added'}`,
  });

  await retireImage(previous, spec);
  return toBillingView(seller);
}

export async function removeImage(userId, kind, { req } = {}) {
  const spec = BILLING_IMAGES[kind];
  if (!spec) throw ApiError.notFound('Unknown billing image');

  const seller = await requireByUser(userId);
  const existing = plain(seller.billingDetails) ?? {};
  const previous = existing[kind] ?? null;
  if (!previous) return toBillingView(seller);

  seller.billingDetails = { ...existing, [kind]: null, updatedAt: new Date() };
  await seller.save();

  await recordAudit({
    req,
    actor: userId,
    seller: seller._id,
    action: spec.action,
    resourceType: 'SellerProfile',
    resourceId: seller._id,
    before: auditView(existing),
    after: auditView(plain(seller.billingDetails)),
    message: `${spec.label} removed`,
  });

  await retireImage(previous, spec);
  return toBillingView(seller);
}

export default {
  BILLING_IMAGES,
  SIGNATURE_PREVIEW_SECONDS,
  maskPan,
  toBillingView,
  getForOwner,
  getForAdmin,
  updateDetails,
  replaceImage,
  removeImage,
};
