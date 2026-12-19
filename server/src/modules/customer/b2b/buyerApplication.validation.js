import { z } from 'zod';
import { fields, optionalFields, rules } from '../../shared/fields.validation.js';
import { BUYER_DOCUMENT_TYPE_VALUES, BUYER_REVIEW_DECISIONS, BUYER_APPLICATION_STATUS } from '../../../constants/b2bVerification.js';

/**
 * Phase 3 — business buyer application requests.
 *
 * The same shared rules as every other form (`fieldRules.js`), so the web
 * app, the mobile app and the server refuse the same values with the same
 * words. The GSTIN must contain the PAN (characters 3-12).
 */

const gstinBelongsToPan = (body, ctx) => {
  const error = rules.checkGstinMatchesPan(body.gstin ?? null, body.pan ?? null);
  if (error) ctx.addIssue({ code: 'custom', message: error, path: ['gstin'] });
};

/** Create Account → "Business buyer": the three facts asked at signup. */
export const signupBusinessApplicationSchema = z
  .object({
    legalName: fields.businessName('Legal business name'),
    gstin: fields.gstin(),
    pan: fields.pan(),
  })
  .strict()
  .superRefine(gstinBelongsToPan);

const addressSchema = z
  .object({
    line1: optionalFields.addressLine('Address line 1'),
    line2: optionalFields.addressLine('Address line 2'),
    city: optionalFields.city(),
    state: optionalFields.state(),
    pincode: optionalFields.pincode(),
  })
  .strict();

/** The details on the account page. All optional while a draft; complete at submit. */
export const applicationDetailsSchema = z
  .object({
    legalName: z.preprocess(
      (raw) => (typeof raw === 'string' && raw.trim() === '' ? null : raw),
      fields.businessName('Legal business name').nullable().optional(),
    ),
    gstin: optionalFields.gstin(),
    pan: optionalFields.pan(),
    contactPerson: optionalFields.personName('Contact person'),
    address: addressSchema.optional(),
  })
  .strict()
  .superRefine(gstinBelongsToPan);

export const uploadBuyerDocumentSchema = z
  .object({
    type: z.enum(BUYER_DOCUMENT_TYPE_VALUES, { error: 'Choose the document type' }),
    label: optionalFields.text('Label', 120),
    // Multipart sends strings.
    maskedConfirmed: z
      .union([z.boolean(), z.enum(['true', 'false'])])
      .transform((value) => value === true || value === 'true')
      .optional(),
  })
  .strict();

export const buyerDocumentIdSchema = z.object({
  documentId: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid document id'),
});

/* ---------------------------------- admin --------------------------------- */

export const applicationIdSchema = z.object({
  id: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid application id'),
});

export const adminApplicationDocumentSchema = applicationIdSchema.extend({
  documentId: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid document id'),
});

export const listApplicationsQuerySchema = z.object({
  status: z.enum(Object.values(BUYER_APPLICATION_STATUS)).optional(),
  page: z.coerce.number().int().min(1).max(1000).default(1),
  limit: z.coerce.number().int().min(1).max(100).default(20),
});

export const reviewApplicationSchema = z
  .object({
    decision: z.enum(BUYER_REVIEW_DECISIONS),
    reason: optionalFields.text('Reason', 1000),
    documentNotes: z
      .array(
        z
          .object({
            documentId: z.string().regex(/^[a-f\d]{24}$/i, 'Invalid document id'),
            note: z.string().trim().min(1).max(1000),
          })
          .strict(),
      )
      .max(20)
      .optional(),
    maskedAadhaarChecked: z.boolean().optional(),
  })
  .strict()
  .refine((body) => body.decision === 'APPROVE' || Boolean(body.reason), {
    message: 'Give a reason for this decision',
    path: ['reason'],
  });
