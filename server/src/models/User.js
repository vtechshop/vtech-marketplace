import mongoose from 'mongoose';
import bcrypt from 'bcryptjs';
import env from '../config/env.js';
import { ROLE_VALUES, DEFAULT_ROLE, accountTypeOf, hasRoleConflict } from '../constants/roles.js';
import { resolvePermissions } from '../constants/permissions.js';

/**
 * The single account model for the entire platform.
 *
 * There is one users collection, not one per audience. A person who buys, then
 * starts selling, then joins the affiliate programme keeps one identity and
 * gains roles. Role-specific data (vendor KYC and payout details, B2B company
 * and tax numbers, affiliate commission settings) belongs in separate profile
 * collections that reference this document — that keeps this schema stable as
 * the business modules land.
 */

const { Schema } = mongoose;

const userSchema = new Schema(
  {
    firstName: {
      type: String,
      required: [true, 'First name is required'],
      trim: true,
      maxlength: 60,
    },
    lastName: {
      type: String,
      required: [true, 'Last name is required'],
      trim: true,
      maxlength: 60,
    },
    email: {
      type: String,
      required: [true, 'Email is required'],
      unique: true,
      lowercase: true,
      trim: true,
      index: true,
    },
    phone: {
      type: String,
      trim: true,
      default: null,
    },
    password: {
      type: String,
      required: [true, 'Password is required'],
      minlength: 8,
      // Never returned unless a query explicitly does .select('+password').
      select: false,
    },
    roles: {
      type: [String],
      enum: {
        values: ROLE_VALUES,
        message: '{VALUE} is not a supported role',
      },
      default: [DEFAULT_ROLE],
      validate: {
        validator: (roles) => Array.isArray(roles) && roles.length > 0,
        message: 'A user must have at least one role',
      },
      index: true,
    },
    avatar: {
      url: { type: String, default: null },
      publicId: { type: String, default: null },
    },
    status: {
      type: String,
      enum: ['ACTIVE', 'SUSPENDED', 'PENDING_VERIFICATION'],
      default: 'ACTIVE',
      index: true,
    },
    emailVerifiedAt: { type: Date, default: null },
    lastLoginAt: { type: Date, default: null },

    /**
     * Bumping this invalidates every access token already issued to the user,
     * without needing a denylist. Raise it on password change, role change or
     * forced logout; `authenticate` rejects tokens carrying an older value.
     */
    tokenVersion: { type: Number, default: 0 },
  },
  {
    timestamps: true,
    toJSON: {
      virtuals: true,
      transform(_doc, ret) {
        delete ret.password;
        delete ret.__v;
        return ret;
      },
    },
    toObject: { virtuals: true },
  },
);

userSchema.virtual('fullName').get(function getFullName() {
  return `${this.firstName} ${this.lastName}`.trim();
});

userSchema.virtual('permissions').get(function getPermissions() {
  return resolvePermissions(this.roles);
});

// Hash on create and on any password change, in one place, so no controller
// can ever forget to do it.
//
// No `next` parameter: Mongoose 9 passes no `next` callback to pre-hooks at
// all - not to async ones, and not to sync ones either. Calling it throws
// `next is not a function` on EVERY save, the early return included. A hook
// signals completion by resolving and failure by rejecting.
userSchema.pre('save', async function hashPassword() {
  if (!this.isModified('password')) return;

  this.password = await bcrypt.hash(this.password, env.BCRYPT_SALT_ROUNDS);
});

userSchema.methods.comparePassword = function comparePassword(candidate) {
  return bcrypt.compare(candidate, this.password);
};

userSchema.methods.hasRole = function hasRole(role) {
  return this.roles.includes(role);
};

/** The shape sent to clients — safe by construction. */
userSchema.methods.toPublicJSON = function toPublicJSON() {
  return {
    id: this._id.toString(),
    firstName: this.firstName,
    lastName: this.lastName,
    fullName: this.fullName,
    email: this.email,
    phone: this.phone,
    roles: this.roles,
    // ONE account type per account (docs/RBAC.md "One account type"): the label
    // every client shows. `roleConflict` flags a legacy VENDOR + AFFILIATE
    // account an administrator still has to resolve.
    accountType: accountTypeOf(this.roles),
    roleConflict: hasRoleConflict(this.roles),
    permissions: this.permissions,
    avatar: this.avatar?.url ?? null,
    status: this.status,
    emailVerified: Boolean(this.emailVerifiedAt),
    createdAt: this.createdAt,
  };
};

// Guarded registration: a module registry that re-evaluates this file (the
// test runner isolates modules per spec file) must reuse the compiled model
// rather than throw OverwriteModelError.

/* ========================================================================== *
 * PHASE N3 — indexes that remove a MEASURED blocking sort
 *
 * Every list surface in this codebase had an index of the shape
 * `{ owner, status, createdAt }`. That serves the FILTERED view perfectly and
 * cannot serve the UNFILTERED one at all: with no `status` in the query,
 * `createdAt` is no longer a continuation of the index key pattern, so MongoDB
 * falls back to reading the owner's whole history and sorting it in memory.
 *
 * The unfiltered view is the one that opens by default. So the fast path was
 * the one nobody takes, and the screen everyone lands on was doing a blocking
 * SORT — invisible while a collection is small, and a HARD FAILURE rather than
 * a slowdown once the sorted set passes MongoDB's 32MB in-memory ceiling.
 *
 * Measured, per index, with explain() against Atlas. See migration 017.
 * ========================================================================== */

/**
 * The admin user list. This collection had NO declared index beyond the
 * unique constraints, so an unfiltered listing was a COLLSCAN plus an
 * in-memory sort of every account on the platform.
 */
userSchema.index({ createdAt: -1 }, { name: 'users_recent' });

const User = mongoose.models.User ?? mongoose.model('User', userSchema);

export default User;
