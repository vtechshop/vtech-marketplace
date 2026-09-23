import { z } from 'zod';
import { SELF_ASSIGNABLE_ROLES, DEFAULT_ROLE } from '../../constants/roles.js';

/**
 * Zod schemas for the auth endpoints.
 *
 * Validation lives beside the module it guards rather than in a global schemas
 * folder, so a feature stays reviewable in one directory.
 */

const email = z
  .string()
  .trim()
  .toLowerCase()
  .min(1, 'Email is required')
  .email('Enter a valid email address')
  .max(254);

const password = z
  .string()
  .min(8, 'Password must be at least 8 characters')
  .max(128, 'Password must be at most 128 characters')
  .regex(/[a-zA-Z]/, 'Password must contain at least one letter')
  .regex(/\d/, 'Password must contain at least one number');

const name = (label) =>
  z.string().trim().min(1, `${label} is required`).max(60, `${label} is too long`);

export const registerSchema = z.object({
  firstName: name('First name'),
  lastName: name('Last name'),
  email,
  password,
  phone: z.string().trim().min(6).max(20).optional(),
  // Which kind of account is being opened. ADMIN is absent from this list, so
  // it can never be self-assigned through the public endpoint.
  role: z.enum(SELF_ASSIGNABLE_ROLES).default(DEFAULT_ROLE),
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
