import { z } from 'zod';

/**
 * Which fields a partner needs is checked by the service against the partner's
 * own field list; this only bounds the shape. The credentials object is keyed
 * by field name, every value a string. Nothing here is echoed in an error.
 */
export const saveDeliveryPartnerSchema = z.object({
  provider: z.string().trim().toUpperCase().min(1).max(40),
  credentials: z
    .record(z.string().max(40), z.string().max(500))
    .refine((value) => Object.keys(value).length <= 10, 'Too many credential fields')
    .default({}),
});

/** Optional per-shipment parcel; omitted fields fall back to the seller's saved defaults. */
const dimension = z.coerce.number().gt(0.5).max(500);
export const bookShipmentSchema = z.object({
  idempotencyKey: z.string().trim().min(8).max(128),
  package: z
    .object({
      lengthCm: dimension.optional(),
      breadthCm: dimension.optional(),
      heightCm: dimension.optional(),
      weightKg: z.coerce.number().gt(0).max(500).optional(),
    })
    .optional(),
});
