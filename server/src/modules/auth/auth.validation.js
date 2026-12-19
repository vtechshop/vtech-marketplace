import { z } from 'zod';
import { SELF_ASSIGNABLE_ROLES, DEFAULT_ROLE, ROLES } from '../../constants/roles.js';
import { fields, optionalFields } from '../shared/fields.validation.js';
import { registerAffiliateSchema } from '../affiliate/affiliate.validation.js';
import { signupBusinessApplicationSchema } from '../customer/b2b/buyerApplication.validation.js';

/**
 * Zod schemas for the auth endpoints.
 *
 * Validation lives beside the module it guards rather than in a global schemas
 * folder, so a feature stays reviewable in one directory.
 */

/**
 * The email an account SIGNS IN with: well formed, nothing more.
 *
 * Deliberately looser than `fields.email()`, which registration uses. An
 * account created before the typo check (say `name@company.con`) must still be
 * able to sign in and reset its password with the address it has.
 */
const email = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, 'Email is required')
  .email('Enter a valid email address')
  .max(254);

/** A NEW password: the shared rule (8-64, upper, lower, digit). */
const password = fields.newPassword();

export const registerSchema = z
  .object({
  firstName: fields.firstName(),
  lastName: fields.lastName(),
  // New addresses are checked for typos (`gmail.cpm`); see `email` above.
  email: fields.email(),
  password,
  // Optional; when given, an Indian mobile number, saved as its 10 digits.
  phone: optionalFields.mobile(),
  // Which kind of account is being opened. ADMIN is absent from this list, so
  // it can never be self-assigned through the public endpoint.
  role: z.enum(SELF_ASSIGNABLE_ROLES).default(DEFAULT_ROLE),
  /**
   * "Affiliate" on the Create Account page — the ONLY way to apply. Opens a
   * PENDING application alongside a customer account, in one transaction. It
   * grants no affiliate role: that comes with an administrator's approval.
   * Refused while the programme is closed (auth.service.js).
   */
  affiliateApplication: registerAffiliateSchema.strict().optional(),
  /**
   * Phase 3. "Business buyer" on the Create Account page: the legal name,
   * GSTIN and PAN, checked here (the GSTIN must contain the PAN). While
   * verification is enforced the account opens as a CUSTOMER with a DRAFT
   * application; the documents follow from the account page.
   */
  businessApplication: signupBusinessApplicationSchema.optional(),
  })
  .refine((body) => !body.affiliateApplication || body.role === DEFAULT_ROLE, {
    message: 'An affiliate application is made with a customer account',
    path: ['role'],
  })
  .refine((body) => !body.businessApplication || body.role === ROLES.B2B_BUYER, {
    message: 'Business details are given with a business buyer account',
    path: ['role'],
  });

export const loginSchema = z.object({
  email,
  password: z.string().min(1, 'Password is required'),
});

export const forgotPasswordSchema = z.object({ email });

export const resetPasswordSchema = z.object({
  /**
   * 96 hex characters — 48 random bytes, as `generatePasswordResetToken`
   * produces. Bounded and character-constrained so a megabyte of junk is
   * rejected by the validator rather than by an HMAC computed over it.
   *
   * The length is NOT a secrecy boundary and nothing here reveals whether a
   * well-formed token exists; a malformed one simply fails earlier.
   */
  token: z
    .string()
    .trim()
    .regex(/^[a-f0-9]{96}$/i, 'This reset link is invalid or has expired'),
  newPassword: password,
});

export const changePasswordSchema = z
  .object({
    currentPassword: z.string().min(1, 'Current password is required'),
    newPassword: password,
  })
  .refine((data) => data.currentPassword !== data.newPassword, {
    message: 'New password must be different from the current password',
    path: ['newPassword'],
  });
