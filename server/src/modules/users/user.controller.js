import User from '../../models/User.js';
import ApiError from '../../utils/ApiError.js';
import asyncHandler from '../../utils/asyncHandler.js';
import { sendSuccess, sendPaginated } from '../../utils/ApiResponse.js';
import { resolvePermissions } from '../../constants/permissions.js';

/**
 * Account endpoints only.
 *
 * Anything role-specific — vendor storefronts, B2B company profiles, affiliate
 * payouts — belongs in its own module with its own profile collection. This
 * one stays limited to the identity every user has.
 */

export const getMe = asyncHandler(async (req, res) =>
  sendSuccess(res, {
    message: 'Profile fetched',
    data: {
      user: req.user.toPublicJSON(),
      permissions: resolvePermissions(req.user.roles),
    },
  }),
);

export const updateMe = asyncHandler(async (req, res) => {
  const updates = req.validated.body;

  Object.assign(req.user, updates);
  await req.user.save();

  return sendSuccess(res, {
    message: 'Profile updated',
    data: { user: req.user.toPublicJSON() },
  });
});

/**
 * Admin listing. Guarded by PERMISSIONS.USER_READ_ANY in the router, and it
 * doubles as the reference implementation of the pagination envelope.
 */
export const listUsers = asyncHandler(async (req, res) => {
  const { page, limit, role, status, search } = req.validated.query;

  const filter = {};
  if (role) filter.roles = role;
  if (status) filter.status = status;
  if (search) {
    // Escape user input before it becomes a regular expression.
    const safe = search.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    filter.$or = [
      { firstName: { $regex: safe, $options: 'i' } },
      { lastName: { $regex: safe, $options: 'i' } },
      { email: { $regex: safe, $options: 'i' } },
    ];
  }

  const [users, total] = await Promise.all([
    User.find(filter)
      .sort({ createdAt: -1 })
      .skip((page - 1) * limit)
      .limit(limit),
    User.countDocuments(filter),
  ]);

  return sendPaginated(res, {
    items: users.map((user) => user.toPublicJSON()),
    page,
    limit,
    total,
    message: 'Users fetched',
  });
});

export const getUserById = asyncHandler(async (req, res) => {
  const user = await User.findById(req.params.userId);
  if (!user) throw ApiError.notFound('User not found');

  return sendSuccess(res, {
    message: 'User fetched',
    data: { user: user.toPublicJSON() },
  });
});
