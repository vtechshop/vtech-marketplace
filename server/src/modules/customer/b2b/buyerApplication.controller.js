import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated } from '../../../utils/ApiResponse.js';
import businessBuyerApplicationService from '../../../services/businessBuyerApplication.service.js';
import { BUYER_DOCUMENT_LABELS } from '../../../constants/b2bVerification.js';

/**
 * Phase 3 — the applicant's own business buyer application.
 *
 * Every handler acts on the CALLER's application: no id is read from the
 * request except a document id, and that is looked up under the caller.
 */

function configView(config) {
  return {
    enforced: config.enforced,
    requiredDocumentTypes: config.requiredDocumentTypes,
    optionalDocumentTypes: config.optionalDocumentTypes,
    acceptMaskedAadhaar: config.acceptMaskedAadhaar,
    documentLabels: BUYER_DOCUMENT_LABELS,
  };
}

async function ownView(userId) {
  const { application, documents, config, canStartNew } = await businessBuyerApplicationService.getOwn(userId);
  return {
    application: application?.toOwnerJSON() ?? null,
    documents: documents.map((document) => document.toSafeJSON()),
    requirements: configView(config),
    canStartNew,
  };
}

/** GET /customer/b2b/application */
export const getApplication = asyncHandler(async (req, res) =>
  sendSuccess(res, { message: 'Business buyer application', data: await ownView(req.auth.userId) }),
);

/** POST /customer/b2b/application — start one (also after a rejection). */
export const startApplication = asyncHandler(async (req, res) => {
  await businessBuyerApplicationService.startApplication(req.auth.userId, req.validated.body, {
    source: 'ACCOUNT',
    req,
  });
  return sendCreated(res, {
    message: 'Application started. Add your documents and submit it for review.',
    data: await ownView(req.auth.userId),
  });
});

/** PUT /customer/b2b/application — details, while DRAFT or CHANGES_REQUESTED. */
export const updateApplication = asyncHandler(async (req, res) => {
  await businessBuyerApplicationService.updateOwn(req.auth.userId, req.validated.body, { req });
  return sendSuccess(res, { message: 'Application saved', data: await ownView(req.auth.userId) });
});

/** POST /customer/b2b/application/documents — multipart, one file. */
export const uploadDocument = asyncHandler(async (req, res) => {
  const document = await businessBuyerApplicationService.uploadDocument(req.auth.userId, req.file, {
    type: req.validated.body.type,
    label: req.validated.body.label ?? null,
    maskedConfirmed: req.validated.body.maskedConfirmed === true,
    req,
  });
  return sendCreated(res, { message: 'Document uploaded', data: { document: document.toSafeJSON() } });
});

/** GET /customer/b2b/application/documents/:documentId/link — a five-minute link. */
export const getDocumentLink = asyncHandler(async (req, res) => {
  const link = await businessBuyerApplicationService.ownDocumentLink(
    req.auth.userId,
    req.validated.params.documentId,
  );
  return sendSuccess(res, { message: 'Temporary link created', data: link });
});

/** DELETE /customer/b2b/application/documents/:documentId */
export const deleteDocument = asyncHandler(async (req, res) => {
  await businessBuyerApplicationService.deleteDocument(req.auth.userId, req.validated.params.documentId, {
    req,
  });
  return sendSuccess(res, { message: 'Document removed', data: await ownView(req.auth.userId) });
});

/** POST /customer/b2b/application/submit */
export const submitApplication = asyncHandler(async (req, res) => {
  await businessBuyerApplicationService.submit(req.auth.userId, { req });
  return sendSuccess(res, {
    message: 'Application submitted. We will let you know once it has been reviewed.',
    data: await ownView(req.auth.userId),
  });
});
