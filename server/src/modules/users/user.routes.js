import { Router } from 'express';
import { authenticate } from '../../middleware/authenticate.js';
import { authorize, requireSelfOr } from '../../middleware/authorize.js';
import { validate } from '../../middleware/validate.js';
import { PERMISSIONS } from '../../constants/permissions.js';
import * as userController from './user.controller.js';
import { updateProfileSchema, listUsersSchema } from './user.validation.js';
import { audit } from '../admin/adminAccessAudit.js';

/**
 * /api/v1/users
 *
 * Reference for how every future module should declare access: authenticate
 * first, then a permission guard, then validation, then the handler. Guards
 * name a PERMISSION, never a role.
 */

const router = Router();

router.use(authenticate);

router.get('/me', authorize(PERMISSIONS.PROFILE_READ), userController.getMe);

router.patch(
  '/me',
  authorize(PERMISSIONS.PROFILE_UPDATE),
  validate({ body: updateProfileSchema }),
  userController.updateMe,
);

// Admin-only: no other role's permission set includes USER_READ_ANY.
router.get(
  '/',
  authorize(PERMISSIONS.USER_READ_ANY),
  validate({ query: listUsersSchema }),
  audit.usersModuleList,
  userController.listUsers,
);

// Your own record, or anyone's if you hold USER_READ_ANY.
router.get('/:userId', requireSelfOr(PERMISSIONS.USER_READ_ANY), audit.usersModuleDetail, userController.getUserById);

export default router;
