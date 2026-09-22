/**
 * Mirror of `SELLER_TYPES` in `server/src/models/SellerProfile.js`, which is
 * what `registerSellerSchema` validates `sellerType` against.
 *
 * It lived as a private const inside `pages/vendor/VendorOnboarding.jsx` until
 * the signup form needed the same list. Two copies of an enum drift, and the
 * one that drifts is the one nobody is looking at, so it moved here and both
 * screens read it.
 *
 * Values are the server's; the labels are ours. When the backend list changes,
 * change this file in the same commit.
 */
export const SELLER_TYPES = Object.freeze([
  { value: 'MANUFACTURER', label: 'Manufacturer' },
  { value: 'SUPPLIER', label: 'Supplier' },
  { value: 'WHOLESALER', label: 'Wholesaler' },
  { value: 'DISTRIBUTOR', label: 'Distributor' },
  { value: 'RETAILER', label: 'Retailer' },
  { value: 'BRAND', label: 'Brand' },
  { value: 'BUSINESS_SELLER', label: 'Business seller' },
  { value: 'OTHER', label: 'Other' },
]);

/** The default a new seller sees, and the one the onboarding form has always used. */
export const DEFAULT_SELLER_TYPE = 'RETAILER';
