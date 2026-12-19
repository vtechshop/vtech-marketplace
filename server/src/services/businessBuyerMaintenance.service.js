import BusinessBuyerApplication from '../models/BusinessBuyerApplication.js';
import BuyerDocument from '../models/BuyerDocument.js';
import User from '../models/User.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { recordAudit } from './auditLog.service.js';
import notificationService from './notification.service.js';
import { b2bVerificationConfig } from './platformSettings.service.js';
import { deleteAsset, VISIBILITY } from '../config/storage.js';
import { RECIPIENT_TYPE } from '../constants/notifications.js';
import { maskGstin, maskPan } from '../constants/b2bVerification.js';

/**
 * ==========================================================================
 *  BUSINESS BUYER HOUSEKEEPING (Phase 3) — run by a person, never on a timer
 * ==========================================================================
 *
 * Two jobs, both REPORT-ONLY unless told otherwise:
 *
 *   verificationNotices  the one-time notice to existing buyers moved to
 *                        verification by migration 031. Sends only with
 *                        { send: true } — the script requires --send --confirm.
 *
 *   purgeExpiredDocuments  removes STORED FILES of closed (rejected, revoked)
 *                        applications and of removed documents, once older
 *                        than `documentRetentionDays`. Does nothing at all
 *                        while that setting is null (the owner has not decided
 *                        a period). Keeps every record, with masked numbers.
 */

const DAY_MS = 24 * 60 * 60 * 1000;

export async function verificationNotices({ send = false, limit = 500 } = {}) {
  const pending = await BusinessBuyerApplication.find({ 'legacy.noticeStatus': 'PREPARED' })
    .sort({ createdAt: 1 })
    .limit(limit);

  if (!send) return { mode: 'report', prepared: pending.length, sent: 0 };

  let sent = 0;
  for (const application of pending) {
    const user = await User.findById(application.user, { firstName: 1 }).lean();
    if (!user) continue;

    await notificationService.create({
      type: 'B2B_VERIFICATION_REQUIRED',
      recipientId: application.user,
      recipientType: RECIPIENT_TYPE.CUSTOMER,
      scope: 'businessBuyerNotice',
      scopeId: application._id.toString(),
      sourceEvent: 'b2b.verification_notice',
      data: { name: user.firstName ?? 'there' },
    });

    application.legacy.noticeStatus = 'SENT';
    application.legacy.noticeSentAt = new Date();
    await application.save();
    sent += 1;
  }
  return { mode: 'send', prepared: pending.length, sent };
}

export async function purgeExpiredDocuments({ confirm = false, now = new Date(), limit = 500 } = {}) {
  const { documentRetentionDays } = await b2bVerificationConfig({ fresh: true });
  if (!documentRetentionDays) {
    return { mode: 'disabled', reason: 'No retention period is set', eligible: 0, purged: 0 };
  }

  const cutoff = new Date(now.getTime() - documentRetentionDays * DAY_MS);
  const closed = await BusinessBuyerApplication.find(
    { status: { $in: ['REJECTED', 'REVOKED'] }, decidedAt: { $lte: cutoff } },
    { _id: 1 },
  ).lean();
  const closedIds = closed.map((application) => application._id);

  const filter = {
    purgedAt: null,
    'storage.publicId': { $ne: null },
    $or: [{ application: { $in: closedIds } }, { deletedAt: { $ne: null, $lte: cutoff } }],
  };
  const documents = await BuyerDocument.find(filter).limit(limit);

  if (!confirm) {
    return { mode: 'report', retentionDays: documentRetentionDays, eligible: documents.length, purged: 0 };
  }

  let purged = 0;
  for (const document of documents) {
    await deleteAsset(document.storage.publicId, {
      resourceType: document.storage.resourceType,
      visibility: VISIBILITY.PRIVATE,
    }).catch(() => {});
    document.purgedAt = new Date();
    document.storage.publicId = null;
    document.storage.originalFilename = null;
    await document.save();
    await recordAudit({
      actor: null,
      action: AUDIT_ACTIONS.BUYER_DOCUMENT_PURGED,
      resourceType: 'BuyerDocument',
      resourceId: document._id,
      message: `Retention period of ${documentRetentionDays} days passed`,
      before: { type: document.type },
    }).catch(() => {});
    purged += 1;
  }

  // The numbers themselves are no longer needed on a closed application past
  // its period: keep the masked form only.
  let masked = 0;
  for (const id of closedIds) {
    const application = await BusinessBuyerApplication.findById(id);
    if (!application) continue;
    const gstin = application.gstin?.includes('*') ? application.gstin : maskGstin(application.gstin);
    const pan = application.pan?.includes('*') ? application.pan : maskPan(application.pan);
    if (gstin !== application.gstin || pan !== application.pan) {
      await BusinessBuyerApplication.updateOne({ _id: id }, { $set: { gstin, pan } });
      masked += 1;
    }
  }

  return { mode: 'purge', retentionDays: documentRetentionDays, eligible: documents.length, purged, masked };
}

export default { verificationNotices, purgeExpiredDocuments };
