import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendCreated } from '../../utils/ApiResponse.js';
import ApiError from '../../utils/ApiError.js';
import { uploadAsset, FOLDERS, VISIBILITY } from '../../config/storage.js';
import bannerService from '../../services/storefrontBanner.service.js';

/**
 * The Home banners: the storefront's read, and the administrators' management.
 * The rules — who sees what, what may be linked, what an order means — are all
 * in `storefrontBanner.service.js`.
 */

/* ------------------------------------------------------------ storefront */

/** GET /catalog/banners — the retail Home's live banners, in order, for the website and the app. */
export const listLiveBanners = asyncHandler(async (_req, res) => {
  return sendSuccess(res, { message: 'Banners fetched', data: { banners: await bannerService.liveBanners() } });
});

/**
 * GET /customer/b2b/banners — the Wholesale Home's live banners, in order.
 * Behind the same sign-in and B2B_CATALOG_READ as the wholesale catalogue.
 */
export const listLiveWholesaleBanners = asyncHandler(async (_req, res) => {
  return sendSuccess(res, {
    message: 'Banners fetched',
    data: { banners: await bannerService.liveBanners({ channel: 'B2B' }) },
  });
});

/* ----------------------------------------------------------------- admin */

/** Store an uploaded image in the banners folder, through the platform's own storage. */
async function storeImage(req) {
  if (!req.file) {
    throw ApiError.validation('Choose an image for the banner.', [{ field: 'file', message: 'IMAGE_REQUIRED' }]);
  }
  return uploadAsset(req.file.buffer, {
    folder: FOLDERS.STOREFRONT_BANNERS,
    visibility: VISIBILITY.PUBLIC,
    resourceType: 'image',
    filename: req.file.originalname,
  });
}

const actor = (req) => ({ actorId: req.auth.userId, req });

/** GET /admin/banners?channel= — one channel's banners, or every banner. */
export const listBanners = asyncHandler(async (req, res) => {
  const channel = req.validated?.query?.channel;
  return sendSuccess(res, { message: 'Banners fetched', data: { banners: await bannerService.listForAdmin({ channel }) } });
});

/** POST /admin/banners — multipart: the image and the banner's fields. */
export const createBanner = asyncHandler(async (req, res) => {
  const stored = await storeImage(req);
  try {
    const banner = await bannerService.createBanner(req.validated.body, stored, actor(req));
    return sendCreated(res, { message: 'Banner created', data: { banner } });
  } catch (error) {
    // Nothing was saved, so nothing may be left behind in storage.
    await bannerService.removeBannerImage(stored.publicId);
    throw error;
  }
});

/** PATCH /admin/banners/:bannerId */
export const updateBanner = asyncHandler(async (req, res) => {
  const banner = await bannerService.updateBanner(req.validated.params.bannerId, req.validated.body, actor(req));
  return sendSuccess(res, { message: 'Banner updated', data: { banner } });
});

/** PUT /admin/banners/:bannerId/image — the new image is saved before the old one is removed. */
export const replaceBannerImage = asyncHandler(async (req, res) => {
  const stored = await storeImage(req);
  let result;
  try {
    result = await bannerService.replaceImage(req.validated.params.bannerId, stored, actor(req));
  } catch (error) {
    await bannerService.removeBannerImage(stored.publicId);
    throw error;
  }
  await bannerService.removeBannerImage(result.previous.publicId);
  return sendSuccess(res, { message: 'Banner image replaced', data: { banner: result.view } });
});

/** PATCH /admin/banners/:bannerId/active */
export const setBannerActive = asyncHandler(async (req, res) => {
  const banner = await bannerService.setActive(req.validated.params.bannerId, req.validated.body.isActive, actor(req));
  return sendSuccess(res, { message: banner.isActive ? 'Banner switched on' : 'Banner switched off', data: { banner } });
});

/** PUT /admin/banners/order — every banner of one channel, in the new order. */
export const reorderBanners = asyncHandler(async (req, res) => {
  const banners = await bannerService.reorder(req.validated.body.bannerIds, {
    ...actor(req),
    channel: req.validated.body.channel,
  });
  return sendSuccess(res, { message: 'Banners reordered', data: { banners } });
});

/** DELETE /admin/banners/:bannerId */
export const deleteBanner = asyncHandler(async (req, res) => {
  await bannerService.deleteBanner(req.validated.params.bannerId, actor(req));
  return sendSuccess(res, { message: 'Banner deleted', data: null });
});
