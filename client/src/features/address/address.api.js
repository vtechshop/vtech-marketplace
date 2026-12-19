import { api } from '@/api/client';
import { ENDPOINTS } from '@/api/endpoints';

/**
 * Address book API wrappers.
 *
 * Thin: each returns already-unwrapped data (the axios interceptor strips the
 * `{ success, message, data }` envelope), so hooks deal in domain objects.
 *
 * No business rule lives here. Which address is default, whether a successor
 * gets promoted on delete, whether the book is full — all decided server-side
 * and merely reflected by the UI (master spec rule 11).
 */

export function listAddresses() {
  return api.get(ENDPOINTS.customer.addresses.list);
}

export function createAddress(payload) {
  return api.post(ENDPOINTS.customer.addresses.create, payload);
}

export function updateAddress(addressId, payload) {
  return api.patch(ENDPOINTS.customer.addresses.byId(addressId), payload);
}

export function setDefaultAddress(addressId) {
  return api.patch(ENDPOINTS.customer.addresses.setDefault(addressId));
}

export function deleteAddress(addressId) {
  return api.delete(ENDPOINTS.customer.addresses.byId(addressId));
}

/**
 * A DRAFT address for the coordinates the browser gave, for the customer to
 * check and edit. Saves nothing. Always answers: `{ resolved, reason, address,
 * location }` — an unresolved lookup is not an error.
 */
export function reverseGeocode({ latitude, longitude }) {
  return api.get(ENDPOINTS.customer.addresses.reverseGeocode, {
    params: { lat: latitude, lng: longitude },
  });
}
