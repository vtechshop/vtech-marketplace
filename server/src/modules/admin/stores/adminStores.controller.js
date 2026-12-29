import asyncHandler from '../../../utils/asyncHandler.js';
import { sendPaginated, sendSuccess } from '../../../utils/ApiResponse.js';
import storeService from '../../../services/store.service.js';
import storeDesignService from '../../../services/storeDesign.service.js';

/**
 * SaaS S5. Administrators and sellers' stores: the list, one store, suspend
 * and unsuspend, and decisions on address requests. Every change is audited
 * by the service.
 */

const context = (req) => ({ actorId: req.auth.userId, req });
const reply = (res, message, store) =>
  sendSuccess(res, { message, data: { store: storeService.toAdminJSON(store) } });

/** GET /admin/stores?q&status&slugRequest&page&limit */
export const listStores = asyncHandler(async (req, res) => {
  const { items, total, page, limit, pendingSlugRequests } = await storeService.listForAdmin(
    req.validated.query,
  );
  return sendPaginated(res, {
    items,
    total,
    page,
    limit,
    message: 'Stores',
    meta: { pendingSlugRequests },
  });
});

/** GET /admin/stores/:storeId */
export const getStore = asyncHandler(async (req, res) =>
  reply(res, 'Store', await storeService.getForAdmin(req.validated.params.storeId)),
);

/** POST /admin/stores/:storeId/suspend { reason } */
export const suspendStore = asyncHandler(async (req, res) =>
  reply(
    res,
    'Store suspended',
    await storeService.suspend(req.validated.params.storeId, req.validated.body, context(req)),
  ),
);

/** POST /admin/stores/:storeId/unsuspend { reason } */
export const unsuspendStore = asyncHandler(async (req, res) =>
  reply(
    res,
    'Store unsuspended',
    await storeService.unsuspend(req.validated.params.storeId, req.validated.body, context(req)),
  ),
);

/** POST /admin/stores/:storeId/slug-request/decision { decision, reason? } */
export const decideSlugRequest = asyncHandler(async (req, res) =>
  reply(
    res,
    req.validated.body.decision === 'APPROVED'
      ? 'Address change approved'
      : 'Address change rejected',
    await storeService.decideSlugRequest(
      req.validated.params.storeId,
      req.validated.body,
      context(req),
    ),
  ),
);

/** S6d. GET /admin/stores/:storeId/design: the design, its draft, revisions and collections. */
export const getStoreDesign = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Store design',
    data: await storeDesignService.designForAdmin(req.validated.params.storeId),
  }),
);

/** S6d. GET /admin/stores/:storeId/design/preview?view&version: drawn as shoppers would see it. */
export const previewStoreDesign = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Store design preview',
    data: {
      preview: await storeDesignService.previewForAdmin(
        req.validated.params.storeId,
        req.validated.query,
      ),
    },
  }),
);

/** S6d. POST /admin/stores/:storeId/design/remove { reason }: take the published design down. */
export const removeStoreDesign = asyncHandler(async (req, res) => {
  const store = await storeDesignService.removeDesign(
    req.validated.params.storeId,
    req.validated.body,
    context(req),
  );
  return sendSuccess(res, {
    message: 'Store design removed',
    data: {
      store: storeService.toAdminJSON(store),
      design: storeDesignService.toDesignJSON(store),
    },
  });
});
