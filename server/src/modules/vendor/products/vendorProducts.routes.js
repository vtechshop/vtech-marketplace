import { Router } from 'express';
import { authenticate } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { requireSellerContext } from '../../../middleware/sellerContext.js';
import { refuseFeeLapsedWrites } from '../../../middleware/platformFeeAccess.js';
import { uploadImage, verifyImageContent } from '../../../middleware/upload.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import * as controller from './vendorProducts.controller.js';
import {
  createProductSchema,
  updateProductSchema,
  listVendorProductsSchema,
  productIdSchema,
  channelParamSchema,
  b2cConfigSchema,
  b2bConfigSchema,
  transitionSchema,
  mediaSchema,
  mediaIdSchema,
} from './vendorProducts.validation.js';

/**
 * /api/v1/vendor/products
 *
 * `requireSellerContext` guards the whole router, so only an APPROVED seller
 * reaches any of it — a PENDING applicant cannot start building a catalogue
 * they are not yet cleared to sell.
 *
 * There is no `requireSellerOwnership` middleware here, and that is deliberate:
 * every handler calls productService with `req.sellerId`, and the service
 * asserts ownership itself. Putting the check in the service rather than the
 * route means a future internal caller — a bulk import, an admin tool — cannot
 * bypass it by not passing through Express.
 *
 * CHANNEL CONFIGURATION IS A SEPARATE ENDPOINT from the common product update,
 * so a price change is always attributable to exactly one channel in the audit
 * trail, and a retail edit can never carry a wholesale field with it.
 */

const router = Router();

router.use(authenticate, requireSellerContext, authorize(PERMISSIONS.CATALOG_MANAGE));
// An unpaid annual platform fee (past grace) pauses new listings and edits.
router.use(refuseFeeLapsedWrites);

router
  .route('/')
  .get(validate({ query: listVendorProductsSchema }), controller.listMyProducts)
  .post(validate({ body: createProductSchema }), controller.createProduct);

router
  .route('/:productId')
  .get(validate({ params: productIdSchema }), controller.getMyProduct)
  .patch(
    validate({ params: productIdSchema, body: updateProductSchema }),
    controller.updateProduct,
  );

// One route per channel, each validated against that channel's own schema.
router.put(
  '/:productId/channels/B2C',
  validate({ params: productIdSchema, body: b2cConfigSchema }),
  (req, _res, next) => {
    req.validated.params.channel = 'B2C';
    next();
  },
  controller.configureChannel,
);

router.put(
  '/:productId/channels/B2B',
  validate({ params: productIdSchema, body: b2bConfigSchema }),
  (req, _res, next) => {
    req.validated.params.channel = 'B2B';
    next();
  },
  controller.configureChannel,
);

router.delete(
  '/:productId/channels/:channel',
  validate({ params: channelParamSchema }),
  controller.removeChannel,
);

router.post(
  '/:productId/submit',
  validate({ params: productIdSchema }),
  controller.submitForApproval,
);

router.patch(
  '/:productId/status',
  validate({ params: productIdSchema, body: transitionSchema }),
  controller.transitionStatus,
);

router.post(
  '/:productId/media',
  validate({ params: productIdSchema }),
  uploadImage.single('file'),
  // Phase N11. The bytes, not the Content-Type header the client wrote.
  verifyImageContent,
  validate({ body: mediaSchema }),
  controller.uploadMedia,
);

// publicId travels as a QUERY parameter, not a path segment: a Cloudinary
// public id contains slashes ('marketplace/products/abc'), and Express 5's
// path-to-regexp v8 removed the wildcard syntax that used to absorb them.
// Encoding it into a segment would mean double-escaping on every client.
router.delete(
  '/:productId/media',
  validate({ params: productIdSchema, query: mediaIdSchema }),
  controller.deleteMedia,
);

export default router;
