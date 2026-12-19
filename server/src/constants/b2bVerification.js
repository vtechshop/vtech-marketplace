/**
 * ==========================================================================
 *  BUSINESS BUYER VERIFICATION — the vocabulary (Phase 3)
 * ==========================================================================
 *
 * One place for the statuses, the document types and the masking rules, so
 * the models, the services, the admin screens and the tests cannot drift.
 */

/**
 * An application's standing.
 *
 *   DRAFT              made (at signup, from the account page, or by migration
 *                      031 for an existing buyer); documents not yet submitted
 *   PENDING            submitted, waiting for an administrator
 *   CHANGES_REQUESTED  sent back with notes; corrected and resubmitted on the
 *                      SAME application, as a new round
 *   APPROVED           the account holds B2B_BUYER
 *   REJECTED           final for this application; the applicant may start a
 *                      new one (subject to the abuse controls)
 *   REVOKED            an approval withdrawn by an administrator; final for
 *                      this application, like REJECTED
 */
export const BUYER_APPLICATION_STATUS = Object.freeze({
  DRAFT: 'DRAFT',
  PENDING: 'PENDING',
  CHANGES_REQUESTED: 'CHANGES_REQUESTED',
  APPROVED: 'APPROVED',
  REJECTED: 'REJECTED',
  REVOKED: 'REVOKED',
});

const S = BUYER_APPLICATION_STATUS;

/** The applicant may change details and documents only in these. */
export const EDITABLE_STATUSES = Object.freeze([S.DRAFT, S.CHANGES_REQUESTED]);

/** An application in one of these is "open": no second one may start. */
export const OPEN_STATUSES = Object.freeze([S.DRAFT, S.PENDING, S.CHANGES_REQUESTED, S.APPROVED]);

/** Final for that application. A new one may follow. */
export const CLOSED_STATUSES = Object.freeze([S.REJECTED, S.REVOKED]);

/** Allowed moves. Everything else is refused by the service. */
export const BUYER_APPLICATION_TRANSITIONS = Object.freeze({
  [S.DRAFT]: [S.PENDING],
  [S.PENDING]: [S.APPROVED, S.CHANGES_REQUESTED, S.REJECTED],
  // An application sent back for changes may still be rejected (e.g. fraud found).
  [S.CHANGES_REQUESTED]: [S.PENDING, S.REJECTED],
  [S.APPROVED]: [S.REVOKED],
  [S.REJECTED]: [],
  [S.REVOKED]: [],
});

/** The administrator's decisions. */
export const BUYER_REVIEW_DECISIONS = Object.freeze([
  'APPROVE',
  'REQUEST_CHANGES',
  'REJECT',
  'REVOKE',
  'BLOCK_REAPPLY',
]);

/* -------------------------------------------------------------------------- *
 * Documents
 * -------------------------------------------------------------------------- */

export const BUYER_DOCUMENT_TYPES = Object.freeze({
  PAN_CARD: 'PAN_CARD',
  GST_CERTIFICATE: 'GST_CERTIFICATE',
  PARTNERSHIP_DEED: 'PARTNERSHIP_DEED',
  UDYAM_CERTIFICATE: 'UDYAM_CERTIFICATE',
  SHOP_ESTABLISHMENT_LICENCE: 'SHOP_ESTABLISHMENT_LICENCE',
  TRADE_LICENCE: 'TRADE_LICENCE',
  INCORPORATION_CERTIFICATE: 'INCORPORATION_CERTIFICATE',
  /** Accepted only when the setting allows it, and only MASKED. Never required. */
  MASKED_AADHAAR: 'MASKED_AADHAAR',
});

export const BUYER_DOCUMENT_TYPE_VALUES = Object.freeze(Object.values(BUYER_DOCUMENT_TYPES));

export const BUYER_DOCUMENT_LABELS = Object.freeze({
  PAN_CARD: 'PAN card',
  GST_CERTIFICATE: 'GST registration certificate',
  PARTNERSHIP_DEED: 'Partnership deed',
  UDYAM_CERTIFICATE: 'Udyam registration certificate',
  SHOP_ESTABLISHMENT_LICENCE: 'Shop & Establishment licence',
  TRADE_LICENCE: 'Trade licence',
  INCORPORATION_CERTIFICATE: 'Certificate of incorporation',
  MASKED_AADHAAR: 'Aadhaar (masked copy only)',
});

/**
 * Always required, whatever the settings say. The setting can ADD required
 * types; it can never remove these two (owner's decision, 2026-12-18).
 */
export const ALWAYS_REQUIRED_DOCUMENTS = Object.freeze([
  BUYER_DOCUMENT_TYPES.PAN_CARD,
  BUYER_DOCUMENT_TYPES.GST_CERTIFICATE,
]);

/** The optional supporting documents offered by default. */
export const DEFAULT_OPTIONAL_DOCUMENTS = Object.freeze([
  BUYER_DOCUMENT_TYPES.PARTNERSHIP_DEED,
  BUYER_DOCUMENT_TYPES.UDYAM_CERTIFICATE,
  BUYER_DOCUMENT_TYPES.SHOP_ESTABLISHMENT_LICENCE,
  BUYER_DOCUMENT_TYPES.TRADE_LICENCE,
  BUYER_DOCUMENT_TYPES.INCORPORATION_CERTIFICATE,
]);

export const BUYER_DOCUMENT_STATUS = Object.freeze({
  SUBMITTED: 'SUBMITTED',
  ACCEPTED: 'ACCEPTED',
  NEEDS_CORRECTION: 'NEEDS_CORRECTION',
});

/** Most files one application may hold at once (live, not deleted). */
export const MAX_DOCUMENTS_PER_APPLICATION = 12;

/* -------------------------------------------------------------------------- *
 * Masking
 * -------------------------------------------------------------------------- */

/** `ABCDE1234F` -> `ABCDE****F`. Anything else is masked whole. */
export function maskPan(pan) {
  if (typeof pan !== 'string' || pan.length !== 10) return pan ? '**********' : null;
  return `${pan.slice(0, 5)}****${pan.slice(-1)}`;
}

/** `33ABCDE1234F1Z7` -> `33ABCDE****F1Z7`: the state code and the tail only. */
export function maskGstin(gstin) {
  if (typeof gstin !== 'string' || gstin.length !== 15) return gstin ? '***************' : null;
  return `${gstin.slice(0, 7)}****${gstin.slice(11)}`;
}
