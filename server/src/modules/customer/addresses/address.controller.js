import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated } from '../../../utils/ApiResponse.js';
import * as addressService from './address.service.js';
import { reverseGeocode } from '../../../services/geocoding/reverseGeocode.service.js';

/**
 * HTTP layer for the address book.
 *
 * Thin by design: read `req.validated`, call the service, shape the response.
 * The user id comes from `req.auth.userId` — set by `authenticate` from a
 * verified token — and never from the body or a query parameter (master spec
 * rule 11, §58).
 *
 * Nothing here returns a raw Mongoose document; `toPublicJSON()` decides what
 * leaves the API, so adding a schema field never silently publishes it.
 */

export const listAddresses = asyncHandler(async (req, res) => {
  const addresses = await addressService.listAddresses(req.auth.userId);

  return sendSuccess(res, {
    message: 'Addresses fetched',
    data: {
      addresses: addresses.map((address) => address.toPublicJSON()),
      maxAllowed: addressService.MAX_ADDRESSES,
    },
  });
});

export const getAddress = asyncHandler(async (req, res) => {
  // requireOwnership already loaded and authorised it.
  return sendSuccess(res, {
    message: 'Address fetched',
    data: { address: req.resource.toPublicJSON() },
  });
});

export const createAddress = asyncHandler(async (req, res) => {
  const address = await addressService.createAddress(req.auth.userId, req.validated.body, { req });

  return sendCreated(res, {
    message: 'Address saved',
    data: { address: address.toPublicJSON() },
  });
});

export const updateAddress = asyncHandler(async (req, res) => {
  const address = await addressService.updateAddress(
    req.params.addressId,
    req.auth.userId,
    req.validated.body,
    { req },
  );

  return sendSuccess(res, {
    message: 'Address updated',
    data: { address: address.toPublicJSON() },
  });
});

export const setDefaultAddress = asyncHandler(async (req, res) => {
  const address = await addressService.setDefaultAddress(
    req.params.addressId,
    req.auth.userId,
    { req },
  );

  return sendSuccess(res, {
    message: 'Default address updated',
    data: { address: address.toPublicJSON() },
  });
});

export const deleteAddress = asyncHandler(async (req, res) => {
  const result = await addressService.deleteAddress(
    req.params.addressId,
    req.auth.userId,
    { req },
  );

  return sendSuccess(res, {
    message: 'Address deleted',
    data: result,
  });
});

/**
 * A DRAFT address for the coordinates the browser gave — never saved here.
 * Always 200: an unresolved lookup is an answer (`resolved: false` and why),
 * and the form falls back to manual entry with the coordinates kept.
 */
export const reverseGeocodeLocation = asyncHandler(async (req, res) => {
  const { lat: latitude, lng: longitude } = req.validated.query;
  const result = await reverseGeocode({ latitude, longitude });

  return sendSuccess(res, {
    message: result.resolved ? 'Address found for this location' : 'No address found for this location',
    data: {
      resolved: result.resolved,
      reason: result.resolved ? null : result.reason,
      address: result.resolved ? result.address : null,
      location: { latitude, longitude },
    },
  });
});
