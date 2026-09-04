import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import {
  requireSellerContext,
  requireSellerOwnership,
} from '../../src/middleware/sellerContext.js';
import Product from '../../src/models/Product.js';
import { SELLER_STATUS, CHANNELS } from '../../src/constants/status.js';
import { PERMISSIONS } from '../../src/constants/permissions.js';
import { ROLES } from '../../src/constants/roles.js';
import {
  makeSeller,
  makeSellerUser,
  makeProduct,
  fakeRequest,
  runMiddleware,
} from '../helpers/factories.js';

/**
 * Cross-seller isolation (§33, §58, §62, §70 "Security").
 *
 * The highest-severity bug class in the specification. Seller A must not reach
 * Seller B's anything.
 */

const authFor = (user, permissions = []) => ({
  userId: user._id.toString(),
  roles: user.roles,
  permissions,
});

describe('requireSellerContext', () => {
  it('attaches the seller for an approved account', async () => {
    const { seller, user } = await makeSeller();
    const req = fakeRequest({ auth: authFor(user) });

    const error = await runMiddleware(requireSellerContext, req);

    expect(error).toBeNull();
    expect(req.sellerId).toBe(seller._id.toString());
  });

  it('rejects a user with no seller profile', async () => {
    const user = await makeSellerUser();
    const req = fakeRequest({ auth: authFor(user) });

    const error = await runMiddleware(requireSellerContext, req);

    expect(error?.statusCode).toBe(403);
    expect(error.message).toMatch(/not registered as a seller/i);
    expect(req.seller).toBeUndefined();
  });

  it.each([
    [SELLER_STATUS.PENDING, /under review/i],
    [SELLER_STATUS.UNDER_REVIEW, /under review/i],
    [SELLER_STATUS.SUSPENDED, /suspended/i],
    [SELLER_STATUS.REJECTED, /not approved/i],
    [SELLER_STATUS.CHANGES_REQUIRED, /needs changes/i],
  ])('blocks a %s seller with a distinguishable reason (§2)', async (status, pattern) => {
    const { user } = await makeSeller({ status });
    const req = fakeRequest({ auth: authFor(user) });

    const error = await runMiddleware(requireSellerContext, req);

    expect(error?.statusCode).toBe(403);
    expect(error.message).toMatch(pattern);
  });

  it('is a programming error to use without authenticate()', async () => {
    const error = await runMiddleware(requireSellerContext, fakeRequest({}));
    expect(error?.statusCode).toBe(500);
  });
});

describe('requireSellerOwnership — cross-seller isolation', () => {
  it('loads a resource the seller owns', async () => {
    const { seller, user } = await makeSeller();
    const product = await makeProduct({ seller });

    const req = fakeRequest({
      auth: authFor(user),
      params: { productId: product._id.toString() },
      seller,
    });

    const error = await runMiddleware(requireSellerOwnership(Product, 'productId'), req);

    expect(error).toBeNull();
    expect(req.resource._id.toString()).toBe(product._id.toString());
  });

  it("SELLER A CANNOT READ SELLER B'S PRODUCT (§33)", async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const productOfB = await makeProduct({ seller: b.seller });

    const req = fakeRequest({
      auth: authFor(a.user),
      params: { productId: productOfB._id.toString() },
      seller: a.seller,
    });

    const error = await runMiddleware(requireSellerOwnership(Product, 'productId'), req);

    expect(error).toBeTruthy();
    expect(req.resource).toBeUndefined();
  });

  it("answers 404 — not 403 — so a competitor's catalogue cannot be enumerated", async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const productOfB = await makeProduct({ seller: b.seller });

    const foreign = await runMiddleware(
      requireSellerOwnership(Product, 'productId'),
      fakeRequest({
        auth: authFor(a.user),
        params: { productId: productOfB._id.toString() },
        seller: a.seller,
      }),
    );

    const missing = await runMiddleware(
      requireSellerOwnership(Product, 'productId'),
      fakeRequest({
        auth: authFor(a.user),
        params: { productId: new mongoose.Types.ObjectId().toString() },
        seller: a.seller,
      }),
    );

    // Indistinguishable: existence is not disclosed.
    expect(foreign.statusCode).toBe(404);
    expect(missing.statusCode).toBe(404);
    expect(foreign.message).toBe(missing.message);
  });

  it('treats a malformed id as not-found without querying', async () => {
    const { seller, user } = await makeSeller();
    const req = fakeRequest({
      auth: authFor(user),
      params: { productId: 'not-an-object-id' },
      seller,
    });

    const error = await runMiddleware(requireSellerOwnership(Product, 'productId'), req);
    expect(error?.statusCode).toBe(404);
  });

  it('does not trust a sellerId supplied by the client (§58, §62)', async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const productOfB = await makeProduct({ seller: b.seller });

    // The attacker claims to be seller B in every client-controlled channel.
    const req = fakeRequest({
      auth: authFor(a.user),
      params: { productId: productOfB._id.toString(), sellerId: b.seller._id.toString() },
      seller: a.seller,
      body: { sellerId: b.seller._id.toString() },
      query: { sellerId: b.seller._id.toString() },
    });

    const error = await runMiddleware(requireSellerOwnership(Product, 'productId'), req);

    // Ownership is decided by the session, never by the payload.
    expect(error?.statusCode).toBe(404);
  });

  it('lets an admin override with the right permission', async () => {
    const b = await makeSeller();
    const productOfB = await makeProduct({ seller: b.seller });
    const admin = await makeSellerUser({ roles: [ROLES.ADMIN] });

    const req = fakeRequest({
      auth: authFor(admin, [PERMISSIONS.USER_READ_ANY]),
      params: { productId: productOfB._id.toString() },
    });

    const error = await runMiddleware(
      requireSellerOwnership(Product, 'productId', {
        overridePermission: PERMISSIONS.USER_READ_ANY,
      }),
      req,
    );

    expect(error).toBeNull();
    expect(req.resource._id.toString()).toBe(productOfB._id.toString());
  });

  it('does not override for someone lacking the permission', async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const productOfB = await makeProduct({ seller: b.seller });

    const req = fakeRequest({
      auth: authFor(a.user, []), // no override permission
      params: { productId: productOfB._id.toString() },
      seller: a.seller,
    });

    const error = await runMiddleware(
      requireSellerOwnership(Product, 'productId', {
        overridePermission: PERMISSIONS.USER_READ_ANY,
      }),
      req,
    );

    expect(error?.statusCode).toBe(404);
  });

  it('is a programming error to use without requireSellerContext()', async () => {
    const a = await makeSeller();
    const product = await makeProduct({ seller: a.seller });

    const req = fakeRequest({
      auth: authFor(a.user),
      params: { productId: product._id.toString() },
      // no req.seller
    });

    const error = await runMiddleware(requireSellerOwnership(Product, 'productId'), req);
    expect(error?.statusCode).toBe(500);
  });

  it('supports a custom owner field and target property', async () => {
    const { seller, user } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });

    const req = fakeRequest({
      auth: authFor(user),
      params: { id: product._id.toString() },
      seller,
    });

    const error = await runMiddleware(
      requireSellerOwnership(Product, 'id', { ownerField: 'seller', as: 'product' }),
      req,
    );

    expect(error).toBeNull();
    expect(req.product._id.toString()).toBe(product._id.toString());
  });

  it('refuses to be constructed without a model or param', () => {
    expect(() => requireSellerOwnership(null, 'id')).toThrow(TypeError);
    expect(() => requireSellerOwnership(Product, '')).toThrow(TypeError);
  });
});
