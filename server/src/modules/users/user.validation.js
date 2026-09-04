import { z } from 'zod';
import { pageParam } from '../shared/pagination.validation.js';
import { ROLE_VALUES } from '../../constants/roles.js';

export const updateProfileSchema = z
  .object({
    firstName: z.string().trim().min(1).max(60).optional(),
    lastName: z.string().trim().min(1).max(60).optional(),
    phone: z.string().trim().min(6).max(20).nullable().optional(),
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
