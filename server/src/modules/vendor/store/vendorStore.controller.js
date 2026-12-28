import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess } from '../../../utils/ApiResponse.js';
import storeService from '../../../services/store.service.js';

/**
 * SaaS S3. A seller's own store. The seller comes from the token
 * (`requireSellerContext`); no route takes a store or seller id.
 */

const context = (req) => ({ actorId: req.auth.userId, req });
const reply = (res, message, store) =>
  sendSuccess(res, { message, data: { store: storeService.toOwnerJSON(store) } });

/** GET /vendor/store — created as a draft on the first visit. */
export const getStore = asyncHandler(async (req, res) =>
  reply(res, 'Store fetched', await storeService.getOrCreateForSeller(req.seller, context(req))),
);

/** PATCH /vendor/store — name, description, contact. */
export const updateStore = asyncHandler(async (req, res) =>
  reply(
    res,
    'Store updated',
    await storeService.updateBasics(req.sellerId, req.validated.body, context(req)),
  ),
);

/** GET /vendor/store/slug-check?slug= */
export const checkSlug = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Address checked',
    data: { check: await storeService.checkSlug(req.sellerId, req.validated.query.slug) },
  }),
);

/** PUT /vendor/store/slug { slug } — DRAFT stores only. */
export const setSlug = asyncHandler(async (req, res) =>
  reply(
    res,
    'Store address updated',
    await storeService.setSlug(req.sellerId, req.validated.body.slug, context(req)),
  ),
);

/** PUT /vendor/store/media/:kind — multipart `file` (and `alt` for a banner). */
export const setMedia = asyncHandler(async (req, res) =>
  reply(
    res,
    'Store picture updated',
    await storeService.setMedia(req.sellerId, req.validated.params.kind, req.file, {
      alt: req.validated.body?.alt || null,
      ...context(req),
    }),
  ),
);

/** DELETE /vendor/store/media/:kind */
export const removeMedia = asyncHandler(async (req, res) =>
  reply(
    res,
    'Store picture removed',
    await storeService.removeMedia(req.sellerId, req.validated.params.kind, context(req)),
  ),
);

/** POST /vendor/store/publish — open the store to shoppers (S4a). */
export const publishStore = asyncHandler(async (req, res) =>
  reply(res, 'Store published', await storeService.publish(req.sellerId, context(req))),
);

/** POST /vendor/store/pause — close it for now (S4a). */
export const pauseStore = asyncHandler(async (req, res) =>
  reply(res, 'Store paused', await storeService.pause(req.sellerId, context(req))),
);

/** POST /vendor/store/slug-request { slug, note? } — a live store asks for a new address (S5). */
export const requestSlug = asyncHandler(async (req, res) =>
  reply(
    res,
    'Address change requested',
    await storeService.requestSlug(req.sellerId, req.validated.body, context(req)),
  ),
);

/** DELETE /vendor/store/slug-request — withdraw a pending request, or dismiss a rejected one (S5). */
export const withdrawSlugRequest = asyncHandler(async (req, res) =>
  reply(
    res,
    'Address request cleared',
    await storeService.withdrawSlugRequest(req.sellerId, context(req)),
  ),
);
