import { z } from 'zod';
import { ADDRESS_TYPES } from '../../../models/Address.js';
import { fields, optionalFields } from '../../shared/fields.validation.js';
import { LIMITS } from '../../shared/fieldRules.js';

/**
 * Zod schemas for the address book.
 *
 * Validation lives beside the module it guards. These run BEFORE the handler
 * and their coerced output lands on `req.validated` — controllers read from
 * there, never from the raw request (docs/API_CONVENTIONS.md).
 *
 * The schema is the outer gate and the Mongoose validators are the inner one.
 * Both exist on purpose: a service called from another service never passes
 * through this layer, so the model keeps its own guarantees.
 */

const trimmed = (max) => z.string().trim().max(max);

const optionalText = (max) =>
  trimmed(max)
    .optional()
    // An empty field submitted by a form means "clear it", not "".
    .transform((value) => (value === '' ? null : value))
    .nullable();

/**
 * Formats come from `shared/fieldRules.js`, the rules the website and the app
 * run before sending. A phone is saved as its 10 digits ("+91 98765 43210"
 * arrives, "9876543210" is stored); older addresses keep the text they have
 * until they are next edited.
 */

/**
 * Coordinates from the browser's "Use current location". Optional, and `null`
 * removes them. Plain numbers in range — nothing else is accepted.
 */
const latitude = z.number().finite().min(-90).max(90);
const longitude = z.number().finite().min(-180).max(180);
const location = z.object({ latitude, longitude }).strict().nullable();

/**
 * Every field a customer can set — declared WITHOUT defaults.
 *
 * Defaults are applied only by the create schema. This split is not stylistic:
 * `.default()` survives `.partial()` in Zod, so a shared field set would make
 * an empty PATCH parse to { type: 'HOME', country: 'India', isDefault: false }
 * and silently rewrite a WORK address in Kerala to a HOME address in India.
 * A patch must contain exactly what the customer changed, and nothing else.
 */
const addressFields = {
  label: optionalText(60),
  type: z.enum(ADDRESS_TYPES),
  recipientName: fields.personName('Recipient name'),
  recipientPhone: fields.mobile('Mobile number'),
  line1: fields.addressLine('Address line 1'),
  line2: optionalFields.addressLine('Address line 2'),
  landmark: optionalFields.text('Landmark', LIMITS.landmark.max),
  city: fields.city(),
  state: fields.state(),
  country: trimmed(100).min(1, 'Country is required'),
  pincode: fields.pincode(),
  isDefault: z.boolean(),
  location,
};

/** Create applies the defaults a new address needs. */
export const createAddressSchema = z.object({
  ...addressFields,
  type: addressFields.type.default('HOME'),
  country: addressFields.country.default('India'),
  isDefault: addressFields.isDefault.default(false),
  location: addressFields.location.optional(),
});

/**
 * Partial, and genuinely empty when nothing was sent — a PATCH with no fields
 * is a client bug, and answering 200 to it hides that bug.
 */
export const updateAddressSchema = z
  .object(addressFields)
  .partial()
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update',
  });

export const addressIdSchema = z.object({
  addressId: z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid address id'),
});

/** `?lat=&lng=` for the reverse-geocoding lookup. */
export const reverseGeocodeQuerySchema = z.object({
  lat: z.coerce.number().pipe(latitude),
  lng: z.coerce.number().pipe(longitude),
});
