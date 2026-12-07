import { z } from 'zod';
import asyncHandler from '../../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../../utils/ApiResponse.js';
import inventoryService from '../../../services/inventory.service.js';
import InventoryReservation from '../../../models/InventoryReservation.js';

/**
 * Vendor inventory HTTP layer. Person 2 (supply side).
 *
 * Every handler resolves the record through `inventoryService` with
 * `req.sellerId`, and the service answers 404 for another vendor's product. No
 * route reads a seller id from the request.
 *
 * Quantities are NOT patchable through a general update — they move only
 * through `/adjust`, which records a before/after audit entry and refuses to
 * take on-hand below what is already reserved.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

export const productIdSchema = z.object({ productId: objectId });

export const listInventorySchema = z.object({
  page: z.coerce.number().int().min(1).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  lowStockOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .default(false),
});

/**
 * Either a relative `delta` or an absolute `setTo`, never both — "add 5" and
 * "make it 5" are different intentions and conflating them is how stock counts
 * silently drift.
 */
export const adjustStockSchema = z
  .object({
    channel: z.enum(['B2C', 'B2B']).optional(),
    delta: z.coerce.number().int().optional(),
    setTo: z.coerce.number().int().min(0).optional(),
    reason: z.string().trim().max(300).optional(),
  })
  .refine((data) => (data.delta === undefined) !== (data.setTo === undefined), {
    message: 'Send either a delta or an absolute setTo, not both',
    path: ['delta'],
  });

export const settingsSchema = z
  .object({
    trackInventory: z.boolean().optional(),
    lowStockThreshold: z.coerce.number().int().min(0).max(1_000_000).optional(),
    unit: z.string().trim().min(1).max(40).optional(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one setting to update',
  });

/* -------------------------------------------------------------------------- */

export const listInventory = asyncHandler(async (req, res) => {
  const { items, total, page, limit } = await inventoryService.listForSeller(
    req.sellerId,
    req.validated.query,
  );

  return sendPaginated(res, {
    items: items.map((entry) => ({
      ...entry.toSellerJSON(),
      product: entry.product?.name
        ? {
            id: entry.product._id.toString(),
            name: entry.product.name,
            sku: entry.product.sku,
            status: entry.product.status,
            channels: entry.product.channels,
            image: entry.product.media?.find((asset) => asset.kind === 'IMAGE')?.url ?? null,
          }
        : null,
    })),
    page,
    limit,
    total,
    message: 'Inventory fetched',
  });
});

export const getInventory = asyncHandler(async (req, res) => {
  // Creates an empty record on first access rather than 404ing a product the
  // seller has simply never stocked — but only once the product is shown to be
  // THIS seller's. A competitor's id, or one that does not exist, is the same
  // 404 and writes nothing (Security Fix 4).
  const inventory = await inventoryService.ensureForSeller(
    req.validated.params.productId,
    req.sellerId,
  );

  // What is currently holding this seller's stock, and until when.
  const holds = await InventoryReservation.find({
    'lines.inventory': inventory._id,
    status: 'HELD',
  })
    .sort({ createdAt: -1 })
    .limit(20)
    .select('order lines.$ expiresAt createdAt');

  return sendSuccess(res, {
    message: 'Inventory fetched',
    data: {
      inventory: inventory.toSellerJSON(),
      activeHolds: holds.map((hold) => ({
        orderId: hold.order.toString(),
        quantity: hold.lines?.[0]?.quantity ?? null,
        heldAt: hold.createdAt,
        expiresAt: hold.expiresAt,
      })),
    },
  });
});

export const adjustStock = asyncHandler(async (req, res) => {
  const { inventory } = await inventoryService.adjustStock(
    req.validated.params.productId,
    req.sellerId,
    { ...req.validated.body, req },
  );

  return sendSuccess(res, {
    message: 'Stock updated',
    data: { inventory: inventory.toSellerJSON() },
  });
});

export const updateSettings = asyncHandler(async (req, res) => {
  const inventory = await inventoryService.updateSettings(
    req.validated.params.productId,
    req.sellerId,
    req.validated.body,
    { req },
  );

  return sendSuccess(res, {
    message: 'Inventory settings updated',
    data: { inventory: inventory.toSellerJSON() },
  });
});
