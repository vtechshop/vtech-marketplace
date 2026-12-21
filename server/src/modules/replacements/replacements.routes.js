import { Router } from 'express';
import multer from 'multer';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { requireSellerContext } from '../../middleware/sellerContext.js';
import { uploadImage, verifyImageContent } from '../../middleware/upload.js';
import { isStorageConfigured } from '../../config/storage.js';
import ApiError from '../../utils/ApiError.js';
import { ERROR_CODES } from '../../constants/httpStatus.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import { MAX_EVIDENCE_PHOTOS } from '../../services/replacement.service.js';
import * as controller from './replacements.controller.js';
import {
  adminStatusSchema,
  listReplacementsSchema,
  replacementIdParamsSchema,
  sellerStatusSchema,
} from './replacements.validation.js';

/**
 * Retail replacement requests — the three audience routers.
 *
 *   /api/v1/customer/replacements   customerRouter  (ORDER_READ_OWN)
 *   /api/v1/vendor/replacements     vendorRouter    (approved seller + RETURN_MANAGE)
 *   /api/v1/admin/replacements      adminRouter     (ORDER_READ_ANY to read,
 *                                                    DISPUTE_MANAGE to change)
 *
 * The order-scoped customer routes (`/customer/orders/:orderId/replacements`)
 * live on the orders router. Contract: docs/REPLACEMENTS_API.md.
 */

/* ========================================================================== *
 * Photo upload
 * ========================================================================== */

/**
 * Refuse BEFORE reading the upload when storage is off, so the app can say
 * "Photo upload is not available yet" without the customer waiting for their
 * photos to be sent first.
 */
function requireStorage(_req, _res, next) {
  if (!isStorageConfigured()) {
    return next(
      ApiError.serviceUnavailable(
        'Photo upload is not available yet. You can still send your request without photos.',
        { code: ERROR_CODES.MEDIA_STORAGE_UNAVAILABLE },
      ),
    );
  }
  return next();
}

const receivePhotos = uploadImage.array('photos', MAX_EVIDENCE_PHOTOS);

/** Multer, with the "too many photos" case said plainly. */
function photos(req, res, next) {
  receivePhotos(req, res, (error) => {
    if (
      error instanceof multer.MulterError &&
      (error.code === 'LIMIT_UNEXPECTED_FILE' || error.code === 'LIMIT_FILE_COUNT')
    ) {
      return next(
        ApiError.badRequest(`Attach up to ${MAX_EVIDENCE_PHOTOS} photos in the "photos" field`, {
          code: ERROR_CODES.VALIDATION_ERROR,
        }),
      );
    }
    return next(error);
  });
}

/* ========================================================================== *
 * Customer
 * ========================================================================== */

export const customerRouter = Router();

customerRouter.use(authenticate, authorize(PERMISSIONS.ORDER_READ_OWN));

customerRouter.post(
  '/evidence',
  requireStorage,
  photos,
  verifyImageContent,
  controller.uploadEvidence,
);

customerRouter.get('/', validate({ query: listReplacementsSchema }), controller.listMine);

customerRouter.get('/:id', validate({ params: replacementIdParamsSchema }), controller.getMine);

/* ========================================================================== *
 * Seller
 * ========================================================================== */

/**
 * `requireSellerContext` resolves the seller from the token and admits only an
 * APPROVED seller; every read is then scoped to that seller, so another
 * seller's request is a 404. `RETURN_MANAGE` is the retail returns permission
 * every seller account holds.
 */
export const vendorRouter = Router();

vendorRouter.use(requireSellerContext, authorize(PERMISSIONS.RETURN_MANAGE));

vendorRouter.get('/', validate({ query: listReplacementsSchema }), controller.listForSeller);

vendorRouter.get('/:id', validate({ params: replacementIdParamsSchema }), controller.getForSeller);

vendorRouter.post(
  '/:id/status',
  validate({ params: replacementIdParamsSchema, body: sellerStatusSchema }),
  controller.changeStatusAsSeller,
);

/* ========================================================================== *
 * Administrator — mounted inside admin.routes.js, after its console gate.
 * ========================================================================== */

export function createAdminRouter({ auditList, auditDetail } = {}) {
  const router = Router();
  const passThrough = (_req, _res, next) => next();

  router.get(
    '/',
    authorize(PERMISSIONS.ORDER_READ_ANY),
    validate({ query: listReplacementsSchema }),
    auditList ?? passThrough,
    controller.listForAdmin,
  );

  router.get(
    '/:id',
    authorize(PERMISSIONS.ORDER_READ_ANY),
    validate({ params: replacementIdParamsSchema }),
    auditDetail ?? passThrough,
    controller.getForAdmin,
  );

  router.post(
    '/:id/status',
    authorize(PERMISSIONS.DISPUTE_MANAGE),
    validate({ params: replacementIdParamsSchema, body: adminStatusSchema }),
    controller.changeStatusAsAdmin,
  );

  return router;
}
