import { Router } from 'express';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { requireSellerContext } from '../../../middleware/sellerContext.js';
import { uploadImage, verifyImageContent } from '../../../middleware/upload.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import { FEATURES } from '../../../constants/featureSwitches.js';
import { requireFeature } from '../../../services/featureSwitches.service.js';
import * as controller from './vendorStore.controller.js';
import {
  checkSlugQuerySchema,
  mediaBodySchema,
  mediaKindParamsSchema,
  setSlugSchema,
  slugRequestSchema,
  updateStoreSchema,
} from './vendorStore.validation.js';

/**
 * /api/v1/vendor/store — SaaS S3, a seller's own store settings.
 *
 * APPROVED sellers only (`requireSellerContext`), and only while the `stores`
 * feature switch is on: until then every route answers 403 FEATURE_DISABLED.
 * The switch cannot be turned on in production until store pages ship (S4).
 *
 * Nothing here is public. A store is seen by shoppers only once its owner
 * publishes it (S4a), at /api/v1/stores/:slug.
 */

const router = Router();

router.use(requireSellerContext, requireFeature(FEATURES.STORES));

router.get('/', authorize(PERMISSIONS.STORE_READ_OWN), controller.getStore);
router.patch(
  '/',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ body: updateStoreSchema }),
  controller.updateStore,
);

router.get(
  '/slug-check',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ query: checkSlugQuerySchema }),
  controller.checkSlug,
);
router.put(
  '/slug',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ body: setSlugSchema }),
  controller.setSlug,
);

// SaaS S5. A live store's address changes only with an administrator's approval.
router.post(
  '/slug-request',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ body: slugRequestSchema }),
  controller.requestSlug,
);
router.delete('/slug-request', authorize(PERMISSIONS.STORE_MANAGE), controller.withdrawSlugRequest);

// SaaS S4a. Open the store to shoppers, or pause it. No body.
router.post('/publish', authorize(PERMISSIONS.STORE_PUBLISH), controller.publishStore);
router.post('/pause', authorize(PERMISSIONS.STORE_PUBLISH), controller.pauseStore);

router.put(
  '/media/:kind',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ params: mediaKindParamsSchema }),
  uploadImage.single('file'),
  verifyImageContent,
  validate({ body: mediaBodySchema }),
  controller.setMedia,
);
router.delete(
  '/media/:kind',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ params: mediaKindParamsSchema }),
  controller.removeMedia,
);

export default router;
