import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import businessBuyerApplicationService from '../../../services/businessBuyerApplication.service.js';
import { maskGstin, maskPan } from '../../../constants/b2bVerification.js';

/**
 * Phase 3 — the business buyer review queue.
 *
 * The LIST shows masked PAN and GSTIN. The DETAIL shows them in full, with
 * the documents, and is access-logged on the route (admin.routes.js), as is
 * every document link.
 */

/** GET /admin/business-buyers */
export const listApplications = asyncHandler(async (req, res) => {
  const { applications, total, page, limit } = await businessBuyerApplicationService.listForAdmin(
    req.validated.query,
  );
  return sendPaginated(res, {
    message: 'Business buyer applications',
    items: applications.map((application) => application.toAdminListJSON()),
    page,
    limit,
    total,
  });
});

/** GET /admin/business-buyers/:id */
export const getApplication = asyncHandler(async (req, res) => {
  const { application, documents, rounds, user, earlierApplications } =
    await businessBuyerApplicationService.getForAdmin(req.validated.params.id);

  return sendSuccess(res, {
    message: 'Business buyer application',
    data: {
      application: application.toAdminJSON(),
      applicant: user
        ? {
            id: user._id.toString(),
            name: [user.firstName, user.lastName].filter(Boolean).join(' '),
            email: user.email,
            roles: [...user.roles],
            joinedAt: user.createdAt,
          }
        : null,
      earlierApplications,
      documents: documents.map((document) => ({
        ...document.toSafeJSON(),
        deleted: Boolean(document.deletedAt),
      })),
      rounds: rounds.map((round) => ({
        round: round.round,
        submittedAt: round.submittedAt,
        documentIds: round.documents.map((id) => id.toString()),
        legalName: round.snapshot?.legalName ?? null,
        gstin: round.snapshot?.gstinMasked ?? null,
        pan: round.snapshot?.panMasked ?? null,
        decision: round.decision,
        decidedAt: round.decidedAt,
        reason: round.reason,
      })),
    },
  });
});

/** GET /admin/business-buyers/:id/documents/:documentId/link */
export const getDocumentLink = asyncHandler(async (req, res) => {
  const link = await businessBuyerApplicationService.adminDocumentLink(
    req.validated.params.id,
    req.validated.params.documentId,
  );
  return sendSuccess(res, { message: 'Temporary link created', data: link });
});

const PAST = Object.freeze({
  APPROVE: 'Business buyer approved',
  REQUEST_CHANGES: 'Changes requested from the applicant',
  REJECT: 'Application rejected',
  REVOKE: 'Business buyer access revoked',
  BLOCK_REAPPLY: 'New applications blocked for this account',
});

/** POST /admin/business-buyers/:id/review */
export const reviewApplication = asyncHandler(async (req, res) => {
  const { decision, reason, documentNotes, maskedAadhaarChecked } = req.validated.body;
  const application = await businessBuyerApplicationService.review(
    req.validated.params.id,
    { decision, reason, documentNotes, maskedAadhaarChecked },
    { actorId: req.auth.userId, req },
  );
  return sendSuccess(res, {
    message: PAST[decision],
    data: {
      application: {
        ...application.toAdminListJSON(),
        gstin: maskGstin(application.gstin),
        pan: maskPan(application.pan),
        decisionReason: application.decisionReason,
      },
    },
  });
});
