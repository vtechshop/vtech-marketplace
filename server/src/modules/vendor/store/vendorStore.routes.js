import { Router } from 'express';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { requireSellerContext } from '../../../middleware/sellerContext.js';
import { refuseFeeLapsedWrites } from '../../../middleware/platformFeeAccess.js';
import { uploadImage, verifyImageContent } from '../../../middleware/upload.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import { FEATURES } from '../../../constants/featureSwitches.js';
import { requireFeature } from '../../../services/featureSwitches.service.js';
import * as controller from './vendorStore.controller.js';
import {
  checkSlugQuerySchema,
  collectionParamsSchema,
  createCollectionSchema,
  sectionsBodySchema,
  navigationBodySchema,
  pagesBodySchema,
  updateCollectionSchema,
  mediaBodySchema,
  mediaKindParamsSchema,
  revisionParamsSchema,
  setSlugSchema,
  slugRequestSchema,
  themeBodySchema,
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
 *
 * S6a. /design (the store page's look: draft, publish, versions) also needs
 * the `storeBuilder` switch; while it is off those routes answer 403
 * FEATURE_DISABLED and the store keeps the marketplace's look.
 *
 * S6b. Under /design too: the home page's sections, pictures for them, the
 * owner's draft preview (signed-in owner only; never public, never cached),
 * and the store's hand-picked collections.
 */

const router = Router();

router.use(requireSellerContext, requireFeature(FEATURES.STORES));
// An unpaid annual platform fee (past grace) pauses store changes.
router.use(refuseFeeLapsedWrites);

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
// S6a. Opening needs every readiness check to pass; /readiness lists them.
router.get('/readiness', authorize(PERMISSIONS.STORE_READ_OWN), controller.getReadiness);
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

// SaaS S6a. The store page's design.
const design = Router();
design.use(requireFeature(FEATURES.STORE_BUILDER));
design.get('/', authorize(PERMISSIONS.STORE_READ_OWN), controller.getDesign);
design.put(
  '/theme',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ body: themeBodySchema }),
  controller.saveTheme,
);
// Resolves a theme WITHOUT saving it, for the editor's live preview.
design.post(
  '/theme/preview',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ body: themeBodySchema }),
  controller.previewTheme,
);
design.post('/publish', authorize(PERMISSIONS.STORE_PUBLISH), controller.publishDesign);
design.post('/discard', authorize(PERMISSIONS.STORE_MANAGE), controller.discardDesign);
design.get('/revisions', authorize(PERMISSIONS.STORE_READ_OWN), controller.listRevisions);
design.post(
  '/revisions/:version/restore',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ params: revisionParamsSchema }),
  controller.restoreRevision,
);

// SaaS S6b. The home page's sections (the whole list, in order).
design.put(
  '/sections',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ body: sectionsBodySchema }),
  controller.saveSections,
);
design.post(
  '/images',
  authorize(PERMISSIONS.STORE_MANAGE),
  uploadImage.single('file'),
  verifyImageContent,
  controller.uploadSectionImage,
);
// SaaS S6c. The header and footer menus, and the About page.
design.put(
  '/navigation',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ body: navigationBodySchema }),
  controller.saveNavigation,
);
design.put(
  '/pages',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ body: pagesBodySchema }),
  controller.savePages,
);
// The DRAFT drawn as shoppers would see it. The owner's own, by token.
design.get('/preview', authorize(PERMISSIONS.STORE_READ_OWN), controller.previewDesign);

// SaaS S6b. Collections, for the Featured collection section (S6c: and their own pages).
design.get('/collections', authorize(PERMISSIONS.STORE_READ_OWN), controller.listCollections);
design.post(
  '/collections',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ body: createCollectionSchema }),
  controller.createCollection,
);
design.get(
  '/collections/:id',
  authorize(PERMISSIONS.STORE_READ_OWN),
  validate({ params: collectionParamsSchema }),
  controller.getCollection,
);
design.patch(
  '/collections/:id',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ params: collectionParamsSchema, body: updateCollectionSchema }),
  controller.updateCollection,
);
design.delete(
  '/collections/:id',
  authorize(PERMISSIONS.STORE_MANAGE),
  validate({ params: collectionParamsSchema }),
  controller.deleteCollection,
);

router.use('/design', design);

export default router;
