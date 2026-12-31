import { Router } from 'express';
import { authenticate } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { requireSellerContext } from '../../../middleware/sellerContext.js';
import { refuseFeeLapsedWrites } from '../../../middleware/platformFeeAccess.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import * as controller from './vendorInventory.controller.js';

/**
 * /api/v1/vendor/inventory
 *
 * INVENTORY_READ guards the reads and INVENTORY_MANAGE the writes, both from
 * the shared permission matrix rather than a role check.
 *
 * Addressed by PRODUCT id, not inventory id: the vendor already holds the
 * product id everywhere else in their catalogue, and a one-to-one record does
 * not need a second identifier for them to carry around.
 */

const router = Router();

router.use(authenticate, requireSellerContext);
// An unpaid annual platform fee (past grace) pauses stock changes.
router.use(refuseFeeLapsedWrites);

router.get(
  '/',
  authorize(PERMISSIONS.INVENTORY_READ),
  validate({ query: controller.listInventorySchema }),
  controller.listInventory,
);

router.get(
  '/:productId',
  authorize(PERMISSIONS.INVENTORY_READ),
  validate({ params: controller.productIdSchema }),
  controller.getInventory,
);

// Quantities move ONLY here, never through a general settings patch.
router.post(
  '/:productId/adjust',
  authorize(PERMISSIONS.INVENTORY_MANAGE),
  validate({ params: controller.productIdSchema, body: controller.adjustStockSchema }),
  controller.adjustStock,
);

router.patch(
  '/:productId/settings',
  authorize(PERMISSIONS.INVENTORY_MANAGE),
  validate({ params: controller.productIdSchema, body: controller.settingsSchema }),
  controller.updateSettings,
);

export default router;
