/**
 * The Seller Terms a seller accepts when they submit their application for
 * review (`POST /vendor/verification/submit` with `acceptSellerTerms: true`).
 *
 * The wording lives on the website (`client/src/pages/SellerTerms.jsx`, the
 * `/seller-terms` page) and in the app; `version` identifies it. Whenever that
 * wording changes, this version changes with it — together with
 * `SELLER_TERMS.version` in `client/src/config/business.js` and
 * `mobile/src/features/legal/business.ts` — so every seller's record says
 * which wording they agreed to.
 */
export const SELLER_TERMS_VERSION = '2026-12-05';
