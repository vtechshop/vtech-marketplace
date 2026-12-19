import { z } from 'zod';
import { pageParam } from '../shared/pagination.validation.js';
import { ROLE_VALUES } from '../../constants/roles.js';
import { fields, optionalFields } from '../shared/fields.validation.js';

export const updateProfileSchema = z
  .object({
    firstName: fields.firstName().optional(),
    lastName: fields.lastName().optional(),
    // null or blank removes the number; anything typed must be a mobile number.
    phone: optionalFields.mobile(),
  })
  .refine((data) => Object.keys(data).length > 0, {
    message: 'Provide at least one field to update',
  });

/** Query parameters for the admin user listing. */
export const listUsersSchema = z.object({
  page: pageParam(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  role: z.enum(ROLE_VALUES).optional(),
  status: z.enum(['ACTIVE', 'SUSPENDED', 'PENDING_VERIFICATION']).optional(),
  search: z.string().trim().min(1).max(120).optional(),
});
