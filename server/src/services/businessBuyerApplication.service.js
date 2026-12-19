import mongoose from 'mongoose';
import BusinessBuyerApplication from '../models/BusinessBuyerApplication.js';
import BuyerDocument from '../models/BuyerDocument.js';
import BuyerVerificationRound from '../models/BuyerVerificationRound.js';
import User from '../models/User.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import ApiError from '../utils/ApiError.js';
import { withTransaction } from '../utils/withTransaction.js';
import { recordAudit } from './auditLog.service.js';
import { b2bVerificationConfig } from './platformSettings.service.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import { ROLES } from '../constants/roles.js';
import {
  BUYER_APPLICATION_STATUS,
  BUYER_APPLICATION_TRANSITIONS,
  BUYER_DOCUMENT_LABELS,
  BUYER_DOCUMENT_STATUS,
  BUYER_DOCUMENT_TYPES,
  EDITABLE_STATUSES,
  MAX_DOCUMENTS_PER_APPLICATION,
  OPEN_STATUSES,
  maskGstin,
  maskPan,
} from '../constants/b2bVerification.js';
import { checkGstinMatchesPan } from '../modules/shared/fieldRules.js';
import {
  uploadAsset,
  deleteAsset,
  signPrivateUrl,
  FOLDERS,
  VISIBILITY,
} from '../config/storage.js';

/**
 * ==========================================================================
 *  BUSINESS BUYER APPLICATIONS (Phase 3)
 * ==========================================================================
 *
 * The applicant side (start, edit, upload, submit) and the reviewer side
 * (approve, ask for changes, reject, revoke, block a re-application).
 *
 * The B2B_BUYER role is granted ONLY by `review(APPROVE)` and removed by
 * `review(REVOKE)`, each in the same transaction as the status change. The
 * applicant keeps CUSTOMER throughout, so their account, orders and history
 * are never touched by an application.
 *
 * PAN and GSTIN never appear in an audit row, an event payload or an email:
 * masked values only.
 */

const S = BUYER_APPLICATION_STATUS;
const LINK_TTL_SECONDS = 300;

/* -------------------------------------------------------------------------- *
 * Helpers
 * -------------------------------------------------------------------------- */

function assertTransition(from, to) {
  if (!(BUYER_APPLICATION_TRANSITIONS[from] ?? []).includes(to)) {
    throw ApiError.conflict(`An application that is ${from} cannot become ${to}.`);
  }
}

function move(application, to, { by = null, note = null } = {}) {
  assertTransition(application.status, to);
  application.status = to;
  application.statusHistory.push({ status: to, at: new Date(), by, note });
}

function maskedSummary(application) {
  return {
    status: application.status,
    legalName: application.legalName,
    gstin: maskGstin(application.gstin),
    pan: maskPan(application.pan),
    round: application.round,
  };
}

async function liveDocuments(applicationId) {
  return BuyerDocument.find({ application: applicationId, deletedAt: null }).sort({ createdAt: 1 });
}

/** The details a caller may set. Field by field — never a spread body. */
function applyDetails(application, input = {}) {
  if (input.legalName !== undefined) application.legalName = input.legalName;
  if (input.gstin !== undefined) application.gstin = input.gstin;
  if (input.pan !== undefined) application.pan = input.pan;
  if (input.contactPerson !== undefined) application.contactPerson = input.contactPerson;
  if (input.address) {
    if (!application.address) application.address = {};
    for (const key of ['line1', 'line2', 'city', 'state', 'pincode']) {
      if (input.address[key] !== undefined) application.address[key] = input.address[key];
    }
  }
  const mismatch = checkGstinMatchesPan(application.gstin, application.pan);
  if (mismatch) {
    throw ApiError.validation('Validation failed', [{ field: 'body.gstin', message: mismatch }]);
  }
}

/* -------------------------------------------------------------------------- *
 * Abuse controls on a NEW application
 * -------------------------------------------------------------------------- */

/**
 * Refuses a new application when one is already open, when an administrator
 * blocked re-applying, inside the cooldown after a rejection or revocation,
 * or past the per-account cap. The cooldown and the cap are off while their
 * settings are null (the owner has not decided them yet).
 */
async function assertMayStart(userId, { session } = {}) {
  const applications = await BusinessBuyerApplication.find({ user: userId })
    .sort({ createdAt: -1 })
    .session(session ?? null);

  const open = applications.find((application) => OPEN_STATUSES.includes(application.status));
  if (open) {
    throw ApiError.conflict(
      open.status === S.APPROVED
        ? 'This account is already an approved business buyer.'
        : 'This account already has a business buyer application in progress.',
    );
  }

  if (applications.some((application) => application.reapplyBlock?.at)) {
    throw ApiError.forbidden(
      'A new business buyer application cannot be made from this account. Please contact support.',
    );
  }

  const config = await b2bVerificationConfig();
  const last = applications[0];
  if (last && config.reapplyCooldownDays) {
    const closedAt = last.decidedAt ?? last.updatedAt;
    const opensAt = new Date(closedAt.getTime() + config.reapplyCooldownDays * 24 * 60 * 60 * 1000);
    if (opensAt > new Date()) {
      throw ApiError.conflict(`You can apply again from ${opensAt.toISOString().slice(0, 10)}.`);
    }
  }
  if (config.maxApplicationsPerAccount && applications.length >= config.maxApplicationsPerAccount) {
    throw ApiError.forbidden(
      'This account has reached the limit on business buyer applications. Please contact support.',
    );
  }
}

/* -------------------------------------------------------------------------- *
 * Applicant side
 * -------------------------------------------------------------------------- */

/**
 * Start an application (DRAFT). Used by the account page, and by
 * `POST /auth/register` inside the transaction that creates the account.
 *
 * The caller decides the source; the details are optional here and complete
 * at submission.
 */
export async function startApplication(
  userId,
  input = {},
  { source = 'ACCOUNT', session, req } = {},
) {
  await assertMayStart(userId, { session });

  const application = new BusinessBuyerApplication({
    user: userId,
    status: S.DRAFT,
    source,
    statusHistory: [{ status: S.DRAFT, at: new Date(), by: userId, note: 'Application started' }],
  });
  applyDetails(application, input);
  await application.save({ session });

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.BUYER_APPLICATION_CREATED,
    resourceType: 'BusinessBuyerApplication',
    resourceId: application._id,
    after: { ...maskedSummary(application), source },
    session,
  }).catch(() => {});

  return application;
}

/** The applicant's latest application with its documents, or nulls. */
export async function getOwn(userId) {
  const application = await BusinessBuyerApplication.findOne({ user: userId }).sort({
    createdAt: -1,
    _id: -1,
  });
  const config = await b2bVerificationConfig();
  const documents = application ? await liveDocuments(application._id) : [];

  let canStartNew = !application || !OPEN_STATUSES.includes(application.status);
  if (canStartNew) {
    canStartNew = await assertMayStart(userId).then(
      () => true,
      () => false,
    );
  }

  return { application, documents, config, canStartNew };
}

async function loadOwnEditable(userId) {
  const application = await BusinessBuyerApplication.findOne({ user: userId }).sort({
    createdAt: -1,
    _id: -1,
  });
  if (!application) throw ApiError.notFound('No business buyer application found');
  if (!EDITABLE_STATUSES.includes(application.status)) {
    throw ApiError.conflict(
      application.status === S.PENDING
        ? 'Your application is being reviewed and cannot be changed now.'
        : 'This application can no longer be changed.',
    );
  }
  return application;
}

export async function updateOwn(userId, input, { req } = {}) {
  const application = await loadOwnEditable(userId);
  applyDetails(application, input);
  await application.save();

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.BUYER_APPLICATION_UPDATED,
    resourceType: 'BusinessBuyerApplication',
    resourceId: application._id,
    after: maskedSummary(application),
  }).catch(() => {});

  return application;
}

/**
 * Store one document in PRIVATE storage and record it. Only while the
 * application is editable, only a type the current settings accept, and a
 * masked Aadhaar only when allowed and confirmed masked by the applicant.
 */
export async function uploadDocument(
  userId,
  file,
  { type, label, maskedConfirmed = false, req } = {},
) {
  if (!file?.buffer) throw ApiError.badRequest('Attach a file to upload');
  const application = await loadOwnEditable(userId);
  const config = await b2bVerificationConfig();

  const accepted = [...config.requiredDocumentTypes, ...config.optionalDocumentTypes];
  if (!accepted.includes(type)) {
    throw ApiError.badRequest(`${BUYER_DOCUMENT_LABELS[type] ?? 'This document'} is not accepted.`);
  }
  if (type === BUYER_DOCUMENT_TYPES.MASKED_AADHAAR && maskedConfirmed !== true) {
    throw ApiError.badRequest(
      'Upload only a MASKED Aadhaar copy (only the last 4 digits visible), and confirm it is masked.',
    );
  }

  const count = await BuyerDocument.countDocuments({
    application: application._id,
    deletedAt: null,
  });
  if (count >= MAX_DOCUMENTS_PER_APPLICATION) {
    throw ApiError.conflict(
      `An application can hold at most ${MAX_DOCUMENTS_PER_APPLICATION} documents. Remove one first.`,
    );
  }

  const stored = await uploadAsset(file.buffer, {
    folder: FOLDERS.BUYER_VERIFICATION,
    visibility: VISIBILITY.PRIVATE,
    resourceType: 'auto',
    filename: file.originalname,
  });

  const document = await BuyerDocument.create({
    application: application._id,
    user: userId,
    type,
    label: label ?? null,
    maskedConfirmed: type === BUYER_DOCUMENT_TYPES.MASKED_AADHAAR ? true : false,
    storage: {
      publicId: stored.publicId,
      resourceType: stored.resourceType,
      format: stored.format,
      bytes: stored.bytes,
      originalFilename: stored.originalFilename,
      visibility: VISIBILITY.PRIVATE,
    },
  });

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.BUYER_DOCUMENT_UPLOADED,
    resourceType: 'BuyerDocument',
    resourceId: document._id,
    after: { type, bytes: stored.bytes, application: application._id.toString() },
  }).catch(() => {});

  return document;
}

/**
 * Remove a document. Soft always; the stored file is deleted too only when no
 * submitted round ever cited it — a document a reviewer decided on stays
 * until the retention job's period has passed.
 */
export async function deleteDocument(userId, documentId, { req } = {}) {
  if (!mongoose.isValidObjectId(documentId)) throw ApiError.notFound('Document not found');
  const application = await loadOwnEditable(userId);
  const document = await BuyerDocument.findOne({
    _id: documentId,
    application: application._id,
    user: userId,
    deletedAt: null,
  });
  if (!document) throw ApiError.notFound('Document not found');
  if (document.status === BUYER_DOCUMENT_STATUS.ACCEPTED) {
    throw ApiError.badRequest('An accepted document cannot be removed.');
  }

  document.deletedAt = new Date();
  const cited = await BuyerVerificationRound.exists({ documents: document._id });
  if (!cited && document.storage?.publicId) {
    await deleteAsset(document.storage.publicId, {
      resourceType: document.storage.resourceType,
      visibility: VISIBILITY.PRIVATE,
    }).catch(() => {});
    document.purgedAt = new Date();
  }
  await document.save();

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.BUYER_DOCUMENT_DELETED,
    resourceType: 'BuyerDocument',
    resourceId: document._id,
    before: { type: document.type },
  }).catch(() => {});
}

function linkFor(document) {
  if (!document.storage?.publicId || document.purgedAt) {
    throw ApiError.notFound('This file is no longer stored.');
  }
  return {
    url: signPrivateUrl(document.storage.publicId, {
      resourceType: document.storage.resourceType,
      format: document.storage.format,
      ttlSeconds: LINK_TTL_SECONDS,
    }),
    expiresInSeconds: LINK_TTL_SECONDS,
  };
}

/** A short-lived link to one of the caller's OWN documents. */
export async function ownDocumentLink(userId, documentId) {
  if (!mongoose.isValidObjectId(documentId)) throw ApiError.notFound('Document not found');
  const document = await BuyerDocument.findOne({ _id: documentId, user: userId, deletedAt: null });
  if (!document) throw ApiError.notFound('Document not found');
  return linkFor(document);
}

/** GSTIN/PAN used by another account's application (anything past DRAFT). */
async function duplicateFlagsFor(application) {
  const flags = [];
  for (const field of ['gstin', 'pan']) {
    const value = application[field];
    if (!value) continue;
    const others = await BusinessBuyerApplication.find(
      { [field]: value, user: { $ne: application.user }, status: { $ne: S.DRAFT } },
      { _id: 1, status: 1 },
    ).limit(5);
    for (const other of others) {
      flags.push({ field, otherApplication: other._id, otherStatus: other.status });
    }
  }
  return flags;
}

/**
 * Send the application for review: DRAFT or CHANGES_REQUESTED → PENDING, as a
 * new round. Refused until the details are complete, the GSTIN belongs to the
 * PAN, and every required document is present and not marked for correction.
 */
export async function submit(userId, { req } = {}) {
  const application = await loadOwnEditable(userId);
  const config = await b2bVerificationConfig();

  const errors = [];
  if (!application.legalName)
    errors.push({ field: 'body.legalName', message: 'Legal business name is required' });
  if (!application.gstin) errors.push({ field: 'body.gstin', message: 'GSTIN is required' });
  if (!application.pan) errors.push({ field: 'body.pan', message: 'PAN is required' });
  for (const key of ['line1', 'city', 'state', 'pincode']) {
    if (!application.address?.[key]) {
      errors.push({ field: `body.address.${key}`, message: 'Business address is incomplete' });
    }
  }
  const mismatch = checkGstinMatchesPan(application.gstin, application.pan);
  if (mismatch) errors.push({ field: 'body.gstin', message: mismatch });

  const documents = await liveDocuments(application._id);
  for (const type of config.requiredDocumentTypes) {
    const usable = documents.some(
      (document) =>
        document.type === type && document.status !== BUYER_DOCUMENT_STATUS.NEEDS_CORRECTION,
    );
    if (!usable) {
      errors.push({
        field: `documents.${type}`,
        message: `${BUYER_DOCUMENT_LABELS[type] ?? type} is required`,
      });
    }
  }
  if (errors.length > 0) {
    throw ApiError.validation('Complete your application before submitting it', errors);
  }

  const now = new Date();
  const wasCorrection = application.status === S.CHANGES_REQUESTED;
  move(application, S.PENDING, {
    by: userId,
    note: wasCorrection ? 'Resubmitted with changes' : 'Submitted',
  });
  application.round += 1;
  application.submittedAt = now;
  application.duplicateFlags = await duplicateFlagsFor(application);

  await withTransaction(
    async (session) => {
      await application.save({ session });
      await BuyerVerificationRound.create(
        [
          {
            application: application._id,
            user: userId,
            round: application.round,
            submittedAt: now,
            documents: documents
              .filter((document) => document.status !== BUYER_DOCUMENT_STATUS.NEEDS_CORRECTION)
              .map((document) => document._id),
            snapshot: {
              legalName: application.legalName,
              gstinMasked: maskGstin(application.gstin),
              panMasked: maskPan(application.pan),
            },
          },
        ],
        { session },
      );
    },
    { label: 'buyerApplication.submit' },
  );

  await recordAudit({
    req,
    actor: userId,
    action: AUDIT_ACTIONS.BUYER_APPLICATION_SUBMITTED,
    resourceType: 'BusinessBuyerApplication',
    resourceId: application._id,
    after: maskedSummary(application),
  }).catch(() => {});

  await emit(DOMAIN_EVENTS.BUYER_APPLICATION_SUBMITTED, {
    applicationId: application._id,
    userId: application.user,
    round: application.round,
  });

  return application;
}

/* -------------------------------------------------------------------------- *
 * Reviewer side
 * -------------------------------------------------------------------------- */

export async function listForAdmin({ status, page = 1, limit = 20 } = {}) {
  const filter = {};
  if (status) filter.status = status;
  const [applications, total] = await Promise.all([
    BusinessBuyerApplication.find(filter)
      .sort({ submittedAt: 1, createdAt: 1 })
      .skip((page - 1) * limit)
      .limit(limit),
    BusinessBuyerApplication.countDocuments(filter),
  ]);
  return { applications, total, page, limit };
}

async function loadById(applicationId) {
  if (!mongoose.isValidObjectId(applicationId)) throw ApiError.notFound('Application not found');
  const application = await BusinessBuyerApplication.findById(applicationId);
  if (!application) throw ApiError.notFound('Application not found');
  return application;
}

export async function getForAdmin(applicationId) {
  const application = await loadById(applicationId);
  const [documents, rounds, user, earlier] = await Promise.all([
    BuyerDocument.find({ application: application._id }).sort({ createdAt: 1 }),
    BuyerVerificationRound.find({ application: application._id }).sort({ round: 1 }),
    User.findById(application.user, {
      firstName: 1,
      lastName: 1,
      email: 1,
      roles: 1,
      createdAt: 1,
    }),
    BusinessBuyerApplication.countDocuments({
      user: application.user,
      _id: { $ne: application._id },
    }),
  ]);
  return { application, documents, rounds, user, earlierApplications: earlier };
}

/** A short-lived link to any application's document. The route logs the access. */
export async function adminDocumentLink(applicationId, documentId) {
  if (!mongoose.isValidObjectId(documentId)) throw ApiError.notFound('Document not found');
  const application = await loadById(applicationId);
  const document = await BuyerDocument.findOne({ _id: documentId, application: application._id });
  if (!document) throw ApiError.notFound('Document not found');
  return linkFor(document);
}

export async function pendingCount() {
  return BusinessBuyerApplication.countDocuments({ status: S.PENDING });
}

async function grantRole(userId, session) {
  await User.updateOne({ _id: userId }, { $addToSet: { roles: ROLES.B2B_BUYER } }, { session });
}

/** Take the role away; the account keeps (or gets) CUSTOMER, so it is never role-less. */
async function removeRole(userId, session) {
  await User.updateOne({ _id: userId }, { $pull: { roles: ROLES.B2B_BUYER } }, { session });
  await User.updateOne({ _id: userId }, { $addToSet: { roles: ROLES.CUSTOMER } }, { session });
}

const DECISION_AUDIT = Object.freeze({
  APPROVE: AUDIT_ACTIONS.BUYER_APPROVED,
  REQUEST_CHANGES: AUDIT_ACTIONS.BUYER_CHANGES_REQUESTED,
  REJECT: AUDIT_ACTIONS.BUYER_REJECTED,
  REVOKE: AUDIT_ACTIONS.BUYER_REVOKED,
  BLOCK_REAPPLY: AUDIT_ACTIONS.BUYER_REAPPLY_BLOCKED,
});

const DECISION_EVENT = Object.freeze({
  APPROVE: DOMAIN_EVENTS.BUYER_APPROVED,
  REQUEST_CHANGES: DOMAIN_EVENTS.BUYER_CHANGES_REQUESTED,
  REJECT: DOMAIN_EVENTS.BUYER_REJECTED,
  REVOKE: DOMAIN_EVENTS.BUYER_REVOKED,
});

/**
 * One reviewer decision. A reason is required for everything but APPROVE —
 * and for APPROVE too when the GSTIN or PAN is also on another account's
 * application (owner's decision: flagged for manual review, never approved
 * without the reviewer recording why it is legitimate). Nobody decides their
 * own application.
 */
export async function review(
  applicationId,
  { decision, reason = null, documentNotes = [], maskedAadhaarChecked = false } = {},
  { actorId, req } = {},
) {
  const application = await loadById(applicationId);

  if (actorId && application.user.toString() === actorId.toString()) {
    throw ApiError.forbidden('You cannot review your own business buyer application.');
  }
  const note = typeof reason === 'string' && reason.trim() ? reason.trim() : null;
  if (decision !== 'APPROVE' && !note) {
    throw ApiError.badRequest('A reason is required for this decision.');
  }

  const before = maskedSummary(application);
  const now = new Date();
  const documents = await liveDocuments(application._id);
  const round = application.round
    ? await BuyerVerificationRound.findOne({
        application: application._id,
        round: application.round,
      })
    : null;

  switch (decision) {
    case 'APPROVE': {
      if (application.status === S.APPROVED) return application; // idempotent
      assertTransition(application.status, S.APPROVED);
      const hasAadhaar = documents.some(
        (document) => document.type === BUYER_DOCUMENT_TYPES.MASKED_AADHAAR,
      );
      if (hasAadhaar && maskedAadhaarChecked !== true) {
        throw ApiError.badRequest(
          'Confirm you checked that the Aadhaar copy is masked before approving.',
        );
      }
      if ((application.duplicateFlags?.length ?? 0) > 0 && !note) {
        throw ApiError.validation('Validation failed', [
          {
            field: 'body.reason',
            message:
              'This GSTIN or PAN is also on another account. Write a note saying why approving it is correct.',
          },
        ]);
      }
      move(application, S.APPROVED, { by: actorId, note: note ?? 'Approved' });
      application.decidedAt = now;
      application.decidedBy = actorId ?? null;
      application.decisionReason = null;
      await withTransaction(
        async (session) => {
          await application.save({ session });
          await BuyerDocument.updateMany(
            {
              application: application._id,
              deletedAt: null,
              status: { $ne: BUYER_DOCUMENT_STATUS.NEEDS_CORRECTION },
            },
            { $set: { status: BUYER_DOCUMENT_STATUS.ACCEPTED } },
            { session },
          );
          if (round) {
            round.set({
              decision: 'APPROVED',
              decidedAt: now,
              decidedBy: actorId ?? null,
              reason: note,
            });
            await round.save({ session });
          }
          await grantRole(application.user, session);
        },
        { label: 'buyerApplication.approve' },
      );
      break;
    }

    case 'REQUEST_CHANGES': {
      move(application, S.CHANGES_REQUESTED, { by: actorId, note });
      application.decidedAt = now;
      application.decidedBy = actorId ?? null;
      application.decisionReason = note;
      const notes = new Map(
        (documentNotes ?? [])
          .filter((entry) => entry?.documentId && entry?.note)
          .map((entry) => [entry.documentId.toString(), entry.note]),
      );
      await withTransaction(
        async (session) => {
          await application.save({ session });
          for (const document of documents) {
            const docNote = notes.get(document._id.toString());
            if (docNote) {
              document.status = BUYER_DOCUMENT_STATUS.NEEDS_CORRECTION;
              document.reviewNote = docNote;
              await document.save({ session });
            }
          }
          if (round) {
            round.set({
              decision: 'CHANGES_REQUESTED',
              decidedAt: now,
              decidedBy: actorId ?? null,
              reason: note,
            });
            await round.save({ session });
          }
        },
        { label: 'buyerApplication.requestChanges' },
      );
      break;
    }

    case 'REJECT': {
      move(application, S.REJECTED, { by: actorId, note });
      application.decidedAt = now;
      application.decidedBy = actorId ?? null;
      application.decisionReason = note;
      await withTransaction(
        async (session) => {
          await application.save({ session });
          if (round && !round.decision) {
            round.set({
              decision: 'REJECTED',
              decidedAt: now,
              decidedBy: actorId ?? null,
              reason: note,
            });
            await round.save({ session });
          }
        },
        { label: 'buyerApplication.reject' },
      );
      break;
    }

    case 'REVOKE': {
      move(application, S.REVOKED, { by: actorId, note });
      application.decidedAt = now;
      application.decidedBy = actorId ?? null;
      application.decisionReason = note;
      await withTransaction(
        async (session) => {
          await application.save({ session });
          await removeRole(application.user, session);
        },
        { label: 'buyerApplication.revoke' },
      );
      break;
    }

    case 'BLOCK_REAPPLY': {
      application.reapplyBlock = { at: now, by: actorId ?? null, reason: note };
      application.statusHistory.push({
        status: application.status,
        at: now,
        by: actorId ?? null,
        note: `Re-application blocked: ${note}`,
      });
      await application.save();
      break;
    }

    default:
      throw ApiError.badRequest('Unknown decision');
  }

  await recordAudit({
    req,
    actor: actorId,
    action: DECISION_AUDIT[decision],
    resourceType: 'BusinessBuyerApplication',
    resourceId: application._id,
    message: [
      `Business buyer ${decision}`,
      decision === 'APPROVE' && application.duplicateFlags?.length
        ? ' (shared GSTIN/PAN reviewed)'
        : '',
      note ? `: ${note}` : '',
    ].join(''),
    before,
    after: maskedSummary(application),
  }).catch(() => {});

  if (DECISION_EVENT[decision]) {
    await emit(DECISION_EVENT[decision], {
      applicationId: application._id,
      userId: application.user,
      reason: note,
      round: application.round,
    });
  }

  return application;
}

export const businessBuyerApplicationService = Object.freeze({
  startApplication,
  getOwn,
  updateOwn,
  uploadDocument,
  deleteDocument,
  ownDocumentLink,
  submit,
  listForAdmin,
  getForAdmin,
  adminDocumentLink,
  pendingCount,
  review,
});

export default businessBuyerApplicationService;
