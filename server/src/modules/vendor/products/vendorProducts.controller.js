import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendCreated, sendPaginated } from '../../../utils/ApiResponse.js';
import ApiError from '../../../utils/ApiError.js';
import Product from '../../../models/Product.js';
import productService from '../../../services/product.service.js';
import { holdForSeller } from '../../../services/productReviewHold.service.js';
import { uploadAsset, deleteAsset, FOLDERS, VISIBILITY } from '../../../config/storage.js';

/**
 * Vendor catalog HTTP layer. Person 2 (supply side).
 *
 * Every handler goes through `productService`. This controller contains no
 * query against the `products` collection except the seller's own listing,
 * which builds its filter from `req.sellerId` — never from the request.
 *
 * `req.sellerId` comes from `requireSellerContext`, which resolved it from a
 * verified token. A seller id in a body or query is never read (§58, rule 11).
 */

export const listMyProducts = asyncHandler(async (req, res) => {
  const { page, limit, status, channel, search } = req.validated.query;

  // Scoped to the authenticated seller. There is no code path that lists
  // another vendor's catalogue.
  const filter = { seller: req.sellerId };
  if (status) filter.status = status;
  if (channel) filter.channels = channel;
  if (search) {
    const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { name: { $regex: safe, $options: 'i' } },
      { sku: { $regex: safe, $options: 'i' } },
      { brand: { $regex: safe, $options: 'i' } },
    ];
  }

  const [docs, total] = await Promise.all([
    Product.find(filter).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit),
    Product.countDocuments(filter),
  ]);

  return sendPaginated(res, {
    // Full DTO: a seller may see both of their own channel configurations.
    items: productService.toContractShapeList(docs),
    page,
    limit,
    total,
    message: 'Products fetched',
  });
});

export const getMyProduct = asyncHandler(async (req, res) => {
  // Ownership asserted inside the service; a foreign id answers 404.
  const product = await productService.getForSeller(req.validated.params.productId, req.sellerId);
  const document = await productService.getDocumentForSeller(req.validated.params.productId, req.sellerId);

  return sendSuccess(res, {
    message: 'Product fetched',
    data: {
      product,
      // Why the platform team took it down, so the seller knows what to correct.
      suspension: product.status === 'SUSPENDED'
        ? await productService.latestSuspension(req.validated.params.productId)
        : null,
      // While it waits for review: still being checked, or waiting for an
      // administrator and, in plain words, what the automatic check noticed.
      reviewHold: await holdForSeller(document),
      readiness: productService.validateForSubmission(document),
    },
  });
});

export const createProduct = asyncHandler(async (req, res) => {
  const product = await productService.create(req.validated.body, req.sellerId, { req });

  return sendCreated(res, {
    message: 'Product created as a draft',
    data: { product },
  });
});

export const updateProduct = asyncHandler(async (req, res) => {
  const product = await productService.update(
    req.validated.params.productId,
    req.validated.body,
    req.sellerId,
    { req },
  );

  return sendSuccess(res, { message: 'Product updated', data: { product } });
});

/**
 * Set or clear one channel's configuration.
 *
 * The body is validated against that channel's schema before it reaches the
 * service, and the service asserts afterwards that the OTHER channel was not
 * disturbed (§68.9-10).
 */
export const configureChannel = asyncHandler(async (req, res) => {
  const { productId, channel } = req.validated.params;

  const product = await productService.configureChannel(
    productId,
    channel,
    req.validated.body ?? null,
    req.sellerId,
    { req },
  );

  return sendSuccess(res, {
    message: `${channel} configuration saved`,
    data: { product },
  });
});

export const removeChannel = asyncHandler(async (req, res) => {
  const { productId, channel } = req.validated.params;

  const product = await productService.configureChannel(productId, channel, null, req.sellerId, {
    req,
  });

  return sendSuccess(res, { message: `${channel} removed`, data: { product } });
});

export const submitForApproval = asyncHandler(async (req, res) => {
  const product = await productService.submitForApproval(
    req.validated.params.productId,
    req.sellerId,
    { req },
  );

  return sendSuccess(res, {
    message: 'Submitted for review',
    data: { product },
  });
});

/**
 * Seller-driven status change.
 *
 * The schema admits only DRAFT and ARCHIVED. APPROVED, PUBLISHED, REJECTED and
 * SUSPENDED are admin-only and the service refuses them for a seller caller
 * even if this validation were loosened.
 */
export const transitionStatus = asyncHandler(async (req, res) => {
  const product = await productService.transitionStatus(
    req.validated.params.productId,
    req.validated.body.status,
    { sellerId: req.sellerId, req },
  );

  return sendSuccess(res, { message: `Product moved to ${product.status}`, data: { product } });
});

/* -------------------------------------------------------------------------- *
 * Media — PUBLIC by design
 * -------------------------------------------------------------------------- */

/**
 * Upload a product image.
 *
 * Product media goes to `FOLDERS.PRODUCT_MEDIA`, which is NOT in the
 * always-private set, so it is delivered publicly — a storefront image has to
 * be. That is the opposite of a seller's GST certificate, which the same
 * storage module forces to authenticated delivery. The frozen Product schema
 * makes the distinction explicit: `media.visibility` has exactly one legal
 * value, PUBLIC.
 */
export const uploadMedia = asyncHandler(async (req, res) => {
  if (!req.file) throw ApiError.badRequest('Attach an image to upload');

  const { productId } = req.validated.params;

  // Ownership and the edit rule first: a product that is not this seller's, or
  // is under review or archived, is refused before a byte reaches storage.
  await productService.assertMediaEditable(productId, req.sellerId);

  const stored = await uploadAsset(req.file.buffer, {
    folder: FOLDERS.PRODUCT_MEDIA,
    visibility: VISIBILITY.PUBLIC,
    resourceType: 'image',
    filename: req.file.originalname,
  });

  let product;
  try {
    product = await productService.addMedia(productId, stored, req.sellerId, {
      alt: req.validated.body.alt,
      position: req.validated.body.position,
      req,
    });
  } catch (error) {
    // The image was stored but never attached — the product changed state
    // meanwhile, or the save failed. Nothing points at it, so take it back.
    await deleteAsset(stored.publicId, { resourceType: 'image', visibility: VISIBILITY.PUBLIC }).catch(
      () => {},
    );
    throw error;
  }

  return sendCreated(res, { message: 'Image added', data: { product } });
});

export const deleteMedia = asyncHandler(async (req, res) => {
  const { productId } = req.validated.params;
  const { publicId } = req.validated.query;

  // Ownership, the edit rule and "is this image on this product" are all
  // settled before anything is removed from storage.
  const product = await productService.removeMedia(productId, publicId, req.sellerId, { req });

  try {
    await deleteAsset(publicId, { resourceType: 'image', visibility: VISIBILITY.PUBLIC });
  } catch {
    // Best effort: the reference is already gone from the listing.
  }

  return sendSuccess(res, { message: 'Image removed', data: { product } });
});
