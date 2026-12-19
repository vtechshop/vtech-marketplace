import { Router } from 'express';
import { authenticate } from '../../../middleware/authenticate.js';
import { authorize } from '../../../middleware/authorize.js';
import { validate } from '../../../middleware/validate.js';
import { requireOwnership } from '../../../middleware/resourceOwnership.js';
import { PERMISSIONS } from '../../../constants/permissions.js';
import { reverseGeocodeLimiter } from '../../../middleware/rateLimiter.js';
import Address from '../../../models/Address.js';
import * as addressController from './address.controller.js';
import {
  createAddressSchema,
  updateAddressSchema,
  addressIdSchema,
  reverseGeocodeQuerySchema,
} from './address.validation.js';

/**
 * /api/v1/customer/addresses
 *
 * Order is load-bearing and identical on every route:
 *
 *   authenticate → authorize(permission) → requireOwnership → validate → handler
 *
 * `requireOwnership` sits BEFORE `validate` deliberately: a request for someone
 * else's address should 404 on the id, not leak that the id exists by
 * answering 422 about the body first.
 *
 * Guards name a PERMISSION, never a role — a B2B buyer and a retail customer
 * both keep an address book, and neither is hardcoded here.
 */

const router = Router();

router.use(authenticate);

router
  .route('/')
  .get(authorize(PERMISSIONS.ADDRESS_READ), addressController.listAddresses)
  .post(
    authorize(PERMISSIONS.ADDRESS_MANAGE),
    validate({ body: createAddressSchema }),
    addressController.createAddress,
  );

/**
 * "Use current location": a draft address for the given coordinates. Declared
 * before '/:addressId' so the path is never read as an address id.
 */
router.get(
  '/reverse-geocode',
  authorize(PERMISSIONS.ADDRESS_MANAGE),
  reverseGeocodeLimiter,
  validate({ query: reverseGeocodeQuerySchema }),
  addressController.reverseGeocodeLocation,
);

router
  .route('/:addressId')
  .get(
    authorize(PERMISSIONS.ADDRESS_READ),
    validate({ params: addressIdSchema }),
    requireOwnership(Address, 'addressId'),
    addressController.getAddress,
  )
  .patch(
    authorize(PERMISSIONS.ADDRESS_MANAGE),
    validate({ params: addressIdSchema, body: updateAddressSchema }),
    requireOwnership(Address, 'addressId'),
    addressController.updateAddress,
  )
  .delete(
    authorize(PERMISSIONS.ADDRESS_MANAGE),
    validate({ params: addressIdSchema }),
    requireOwnership(Address, 'addressId'),
    addressController.deleteAddress,
  );

router.patch(
  '/:addressId/default',
  authorize(PERMISSIONS.ADDRESS_MANAGE),
  validate({ params: addressIdSchema }),
  requireOwnership(Address, 'addressId'),
  addressController.setDefaultAddress,
);

export default router;
