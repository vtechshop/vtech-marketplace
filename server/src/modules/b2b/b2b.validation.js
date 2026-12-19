import { z } from 'zod';
import { rules } from '../shared/fields.validation.js';
import { pageParam } from '../shared/pagination.validation.js';
import { RFQ_STATUS_VALUES, QUOTE_STATUS_VALUES, RFQ_VIEW_VALUES } from '../../constants/status.js';

/**
 * B2B procurement request schemas.
 *
 * Shared by the buyer routes (`/customer/b2b`) and the seller routes
 * (`/vendor/b2b`) so the two sides cannot drift into accepting different
 * shapes for the same object. One schema file, two audiences — the same
 * arrangement the payment module uses.
 *
 * WHAT IS ABSENT IS THE SECURITY PROPERTY
 * ---------------------------------------
 * There is no `buyerId`, no `sellerId`, no `buyer`, no `seller` and no status
 * field anywhere below. The buyer comes from `req.auth.userId`, the seller from
 * `req.sellerId` (resolved by `requireSellerContext` from the authenticated
 * account) or from the products on the RFQ. Unknown keys are stripped, so a
 * request that tried to name its own counterparty would not merely be ignored —
 * there is nowhere to put it.
 *
 * MONEY IS INTEGER PAISE, AND THE SCHEMA SAYS SO
 * ----------------------------------------------
 * Every price field is `z.number().int()`. A decimal rupee amount is rejected
 * at the boundary rather than silently floored somewhere downstream. Totals are
 * NOT accepted at all — they are computed server-side from the lines.
 */

const objectId = z.string().regex(/^[0-9a-fA-F]{24}$/, 'Invalid id');

/** Integer minor units. Never a float, never a string. */
const minor = z.number().int().min(0);

export const rfqIdSchema = z.object({ rfqId: objectId });
export const quotationIdSchema = z.object({ quotationId: objectId });
export const conversationIdSchema = z.object({ conversationId: objectId });

/* -------------------------------------------------------------------------- *
 * RFQ
 * -------------------------------------------------------------------------- */

/**
 * One requested item. The messages are the ones the website and the app show
 * under the same fields, so a request that slipped past a form still reads
 * right. The product's own minimum order (and maximum, when it has one) is
 * checked in `rfq.service.js`, where the product is loaded.
 */
const rfqLineSchema = z.object({
  productId: z
    .string({ error: 'Choose a product for this item' })
    .regex(/^[0-9a-fA-F]{24}$/, 'Choose a product for this item'),
  quantity: z
    .number({ error: 'Enter a quantity' })
    .int('Enter a whole number of units')
    .min(1, 'Enter a whole number of units')
    .max(10_000_000, 'Enter at most 10,000,000 units'),
  /** What the buyer hopes to pay. An input to a negotiation, never a price. */
  targetUnitPrice: minor.optional(),
  notes: z.string().trim().max(1000).optional(),
});

const isBlank = (raw) =>
  raw === undefined || raw === null || (typeof raw === 'string' && !raw.trim());

/**
 * Where the goods go: city, state and postal code are REQUIRED on a new
 * request, checked with the shared rules (`fieldRules.js`) the forms use — the
 * state from the country's own list, the postal code by the country's rule
 * (India: a 6-digit PIN code). The country defaults to India, the only one
 * offered today.
 *
 * Every field is checked in one pass, so a request with three problems is told
 * about all three. Only NEW requests pass through here: RFQs stored before
 * these rules are read and answered as they are.
 */
const rfqDeliverySchema = z.preprocess(
  (raw) => (raw === undefined || raw === null ? {} : raw),
  z
    .object({
      city: z.unknown().optional(),
      state: z.unknown().optional(),
      pincode: z.unknown().optional(),
      country: z.unknown().optional(),
      expectedBy: z.coerce.date().optional(),
      incoterms: z.string().trim().max(40).optional(),
    })
    .transform((delivery, ctx) => {
      const country = rules.checkCountry(
        isBlank(delivery.country) ? rules.DEFAULT_COUNTRY : delivery.country,
      );
      const checks = {
        city: rules.checkCity(delivery.city, { label: 'Delivery city' }),
        state: rules.checkRegion(delivery.state, country.value),
        pincode: rules.checkPostalCode(delivery.pincode, country.value ?? rules.DEFAULT_COUNTRY),
        country,
      };

      let failed = false;
      for (const [key, result] of Object.entries(checks)) {
        if (result.error) {
          failed = true;
          ctx.addIssue({ code: 'custom', message: result.error, path: [key] });
        }
      }
      if (failed) return z.NEVER;

      return {
        ...delivery,
        city: checks.city.value,
        state: checks.state.value,
        pincode: checks.pincode.value,
        country: checks.country.value,
      };
    }),
);

export const createRfqSchema = z.object({
  lines: z
    .array(rfqLineSchema, { error: 'Choose at least one product' })
    .min(1, 'Choose at least one product')
    .max(50),
  requirements: z.string().trim().max(4000).optional(),
  notes: z.string().trim().max(2000).optional(),
  delivery: rfqDeliverySchema,
  expiresAt: z.coerce.date().optional(),
  /** false keeps it in DRAFT so the buyer can finish it later. */
  submit: z.boolean().default(true),
});

export const withdrawRfqSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const answerClarificationSchema = z.object({
  clarificationId: objectId,
  answer: z.string().trim().min(1).max(2000),
});

export const requestClarificationSchema = z.object({
  question: z.string().trim().min(1).max(2000),
});

export const rejectRfqSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const listRfqSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(RFQ_STATUS_VALUES).optional(),
  /** A question about where each request stands — see `rfqThread.service.js`. */
  view: z.enum(RFQ_VIEW_VALUES).optional(),
});

/* -------------------------------------------------------------------------- *
 * Quotation
 * -------------------------------------------------------------------------- */

/**
 * A quoted line.
 *
 * `unitPrice` IS taken from the request, and that is correct here and nowhere
 * else: a quotation exists precisely because the price is not the catalogue
 * price. What the request cannot set is the product's tax rate, its identity,
 * or any total — all three are resolved server-side in `quotation.service.js`.
 */
const quotationLineSchema = z.object({
  productId: objectId,
  rfqLine: objectId.optional(),
  quantity: z.number().int().min(1).max(10_000_000),
  unitPrice: z.number().int().min(1),
  notes: z.string().trim().max(1000).optional(),
});

const termsSchema = z
  .object({
    validUntil: z.coerce.date().optional(),
    deliveryTerms: z.string().trim().max(2000).optional(),
    deliveryDays: z.number().int().min(0).max(3650).optional(),
    paymentTerms: z.string().trim().max(2000).optional(),
    advancePercentBasisPoints: z.number().int().min(0).max(10_000).optional(),
    packaging: z.string().trim().max(2000).optional(),
    warranty: z.string().trim().max(2000).optional(),
    notes: z.string().trim().max(2000).optional(),
  })
  .optional()
  .default({});

/** The body every version-authoring endpoint takes: quote, revise, counter. */
const versionBody = {
  lines: z.array(quotationLineSchema).min(1).max(50),
  terms: termsSchema,
  message: z.string().trim().max(2000).optional(),
  deliveryTotal: minor.default(0),
  discountTotal: minor.default(0),
};

export const createQuotationSchema = z.object({
  ...versionBody,
  submit: z.boolean().default(false),
});

export const reviseQuotationSchema = z.object({
  ...versionBody,
  /** A final offer closes the door on further counters from either side. */
  final: z.boolean().default(false),
});

export const counterQuotationSchema = z.object(versionBody);

export const rejectQuotationSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

export const withdrawQuotationSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

/** The supplier agreeing to the buyer's counter. The terms are the buyer's; only a note is sent. */
export const acceptCounterSchema = z.object({
  message: z.string().trim().max(2000).optional(),
});

/** The supplier ending the negotiation. */
export const declineQuotationSchema = z.object({
  reason: z.string().trim().max(500).optional(),
});

/**
 * Acceptance.
 *
 * Carries an address id and nothing else. Not a price, not a quantity, not a
 * version number — the terms accepted are whatever is current on the server,
 * and the buyer is shown exactly those before they click.
 */
export const acceptQuotationSchema = z.object({
  shippingAddressId: objectId,
  billingAddressId: objectId.optional(),
});

export const listQuotationSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  status: z.enum(QUOTE_STATUS_VALUES).optional(),
  rfqId: objectId.optional(),
});

/* -------------------------------------------------------------------------- *
 * Conversation
 * -------------------------------------------------------------------------- */

/**
 * Open a thread from an RFQ, or from a wholesale product page.
 *
 * EXACTLY ONE CONTEXT. The `refine` is what keeps `openConversation` a
 * dispatch rather than a decision: with both sent it would have to pick, and
 * with neither it would have to invent one. Either answer would be the schema's
 * job left undone, and the second is how a thread with no context gets created.
 *
 * No `sellerId` is accepted from the client for either shape — the supplier is
 * read from the RFQ or the listing. See `conversation.service.js`.
 */
export const openConversationSchema = z
  .object({
    rfqId: objectId.optional(),
    productId: objectId.optional(),
  })
  .refine((data) => (data.rfqId === undefined) !== (data.productId === undefined), {
    message: 'Send either an rfqId or a productId, not both',
    path: ['rfqId'],
  });

export const sendMessageSchema = z
  .object({
    body: z.string().trim().max(4000).optional(),
    /**
     * NO ATTACHMENT IS ACCEPTED BY REFERENCE.
     *
     * This used to take `{ publicId }` from the client and store it, and the
     * link endpoint then signed whatever was stored — so a participant could
     * name ANY private asset (another seller's GST certificate, another pair's
     * contract) in their own message and be handed a working link to it. There
     * is no upload route for chat yet, so no id a client sends can have come
     * from one. Until the server performs the upload and records the id itself,
     * a message carries text only.
     */
    attachments: z.array(z.unknown()).max(0, 'Attachments cannot be sent yet').default([]),
  })
  .refine((data) => Boolean(data.body), {
    message: 'A message needs text',
    path: ['body'],
  });

export const listMessagesSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(50),
});

export const listConversationsSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  unreadOnly: z
    .union([z.boolean(), z.enum(['true', 'false'])])
    .transform((value) => value === true || value === 'true')
    .default(false),
});

export const attachmentSchema = z.object({
  conversationId: objectId,
  messageId: objectId,
  attachmentId: objectId,
});
