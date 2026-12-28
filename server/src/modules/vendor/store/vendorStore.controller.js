import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess } from '../../../utils/ApiResponse.js';
import storeService from '../../../services/store.service.js';
import storeDesignService from '../../../services/storeDesign.service.js';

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

/** GET /vendor/store/readiness — what the store still needs before it can open (S6a). */
export const getReadiness = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Store readiness',
    data: { readiness: await storeService.publishReadiness(req.sellerId) },
  }),
);

/* S6a. The store page's design. Needs the `storeBuilder` switch as well. */

const replyDesign = (res, message, store) =>
  sendSuccess(res, { message, data: { design: storeDesignService.toDesignJSON(store) } });

/** GET /vendor/store/design — the draft, the published copy, and the presets. */
export const getDesign = asyncHandler(async (req, res) => {
  const store = await storeDesignService.getDesign(req.sellerId);
  return sendSuccess(res, {
    message: 'Store design',
    data: {
      design: storeDesignService.toDesignJSON(store),
      themes: storeDesignService.themes(),
    },
  });
});

/** PUT /vendor/store/design/theme — save the draft theme. */
export const saveTheme = asyncHandler(async (req, res) =>
  replyDesign(
    res,
    'Design draft saved',
    await storeDesignService.saveTheme(req.sellerId, req.validated.body, context(req)),
  ),
);

/**
 * POST /vendor/store/design/theme/preview — what a theme would look like, and
 * which pairings would fail, without saving anything. The editor's preview
 * uses the server's own arithmetic, so it shows exactly what publishing gives.
 */
export const previewTheme = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Theme preview',
    data: { preview: storeDesignService.previewTheme(req.validated.body) },
  }),
);

/** POST /vendor/store/design/publish — shoppers see the draft from now on. */
export const publishDesign = asyncHandler(async (req, res) =>
  replyDesign(
    res,
    'Design published',
    await storeDesignService.publishDesign(req.sellerId, context(req)),
  ),
);

/** POST /vendor/store/design/discard — back to what shoppers see. */
export const discardDesign = asyncHandler(async (req, res) =>
  replyDesign(
    res,
    'Design changes discarded',
    await storeDesignService.discardDraft(req.sellerId, context(req)),
  ),
);

/** GET /vendor/store/design/revisions — published versions, newest first. */
export const listRevisions = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Design versions',
    data: { revisions: await storeDesignService.listRevisions(req.sellerId) },
  }),
);

/** POST /vendor/store/design/revisions/:version/restore — copy a version into the draft. */
export const restoreRevision = asyncHandler(async (req, res) =>
  replyDesign(
    res,
    'Version copied into your draft',
    await storeDesignService.restoreRevision(
      req.sellerId,
      req.validated.params.version,
      context(req),
    ),
  ),
);
