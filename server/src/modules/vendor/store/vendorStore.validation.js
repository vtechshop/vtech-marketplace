import { z } from 'zod';
import { field, optionalFields, rules } from '../../shared/fields.validation.js';
import { STORE_LIMITS, STORE_MEDIA_KINDS } from '../../../constants/stores.js';

/**
 * SaaS S3. What a seller may change about their store's draft. Strict: a
 * field not named here is refused, so status, seller, slug and pictures can
 * only change through their own routes.
 */
export const updateStoreSchema = z
  .object({
    name: field(rules.checkBusinessName, {
      label: 'Store name',
      min: STORE_LIMITS.nameMin,
      max: STORE_LIMITS.nameMax,
    }).optional(),
    // Blank (or null) clears it.
    description: z
      .union([z.null(), z.string()])
      .transform((raw, ctx) => {
        const { value, error } = rules.checkText(raw ?? '', {
          label: 'Description',
          max: STORE_LIMITS.descriptionMax,
          required: false,
          multiline: true,
        });
        if (error) {
          ctx.addIssue({ code: 'custom', message: error });
          return z.NEVER;
        }
        return value ?? '';
      })
      .optional(),
    contact: z
      .object({
        email: optionalFields.email('Store email'),
        phone: optionalFields.phone('Store phone'),
        addressLine: optionalFields.addressLine('Address'),
        city: optionalFields.city(),
        state: optionalFields.state(),
        pincode: optionalFields.pincode(),
        showAddress: z.boolean().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();

/** The address, checked again on the server whatever the screen said. */
export const setSlugSchema = z.object({ slug: z.string().trim().min(1).max(80) }).strict();

/** S5. Ask to change a live store's address, with an optional note for the administrator. */
export const slugRequestSchema = z
  .object({
    slug: z.string().trim().min(1).max(80),
    note: z.string().trim().max(STORE_LIMITS.slugRequestNoteMax).optional(),
  })
  .strict();

export const checkSlugQuerySchema = z.object({ slug: z.string().trim().min(1).max(80) }).strict();

export const mediaKindParamsSchema = z.object({ kind: z.enum(STORE_MEDIA_KINDS) }).strict();

/** Sent with a banner upload (multipart field). */
export const mediaBodySchema = z
  .object({ alt: z.string().trim().max(STORE_LIMITS.bannerAltMax).optional() })
  .strict();
