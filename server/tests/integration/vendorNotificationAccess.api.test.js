import { describe, it, expect } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller, makeUser } from '../helpers/factories.js';
import { SELLER_STATUS } from '../../src/constants/status.js';
import { ROLES } from '../../src/constants/roles.js';

/**
 * ==========================================================================
 *  WHO MAY READ A VENDOR INBOX
 * ==========================================================================
 *
 * A seller whose application was rejected has exactly one thing they need from
 * the platform: the message saying why. So the vendor notification mount is
 * gated on seller IDENTITY, not on seller CAPABILITY — every seller status
 * reaches it, and nothing else does.
 *
 * That is easy to state and easy to lose, because it is expressed in the ORDER
 * and SHAPE of middleware rather than in any one line of logic. It was lost
 * once already: `vendorSettlements.routes.js` carried a bare
 * `router.use(requireSellerContext)`, and because that router is mounted at `/`
 * (it serves two prefixes), the guard ran for every sibling mounted after it —
 * including `/notifications`. A PENDING seller asking why they were pending got
 * "Your seller account is still under review".
 *
 * Nothing in the settlement tests could have caught that: settlements behaved
 * correctly throughout. The damage was entirely to a neighbour. These specs
 * therefore assert the whole matrix — the two surfaces together, for every
 * identity — because the invariant only exists in the relationship between
 * them.
 */

const NOTIFICATIONS = '/api/v1/vendor/notifications?page=1&limit=5';
const UNREAD = '/api/v1/vendor/notifications/unread-count';
const SETTLEMENTS = '/api/v1/vendor/settlements?page=1&limit=5';
const BALANCE = '/api/v1/vendor/settlements/balance';
const PAYOUTS = '/api/v1/vendor/payouts?page=1&limit=5';
const PRODUCTS = '/api/v1/vendor/products?limit=5';

/** A seller in a given state, plus a token for them. */
async function sellerInState(status) {
  const user = await makeUser({ roles: [ROLES.CUSTOMER, ROLES.VENDOR] });
  const { seller } = await makeSeller({ user, status });

  const signIn = await api()
    .post('/api/v1/auth/login')
    .send({ email: user.email, password: 'TestPassword123' });

  expect(signIn.status, `could not sign in the ${status} seller`).toBe(200);
  return { token: signIn.body.data.accessToken, seller, user };
}

const statusOf = (token) => async (path) => (await authed(token).get(path)).status;

describe('the vendor inbox is gated on seller identity, not capability', () => {
  /**
   * THE DEFECT, STATED AS A TEST.
   *
   * Every one of these was 403 while the settlement router's root middleware
   * was unscoped, and the seller had no way to find out why they were pending.
   */
  it.each([
    ['PENDING', SELLER_STATUS.PENDING],
    ['REJECTED', SELLER_STATUS.REJECTED],
    ['SUSPENDED', SELLER_STATUS.SUSPENDED],
    ['UNDER_REVIEW', SELLER_STATUS.UNDER_REVIEW],
  ])('a %s seller can read their own notifications', async (_label, status) => {
    const { token } = await sellerInState(status);
    const get = statusOf(token);

    expect(await get(NOTIFICATIONS), 'the inbox explaining this status was unreachable').toBe(200);
    expect(await get(UNREAD)).toBe(200);
  });

  /**
   * ...AND STILL CANNOT TRADE.
   *
   * The other half of the invariant. A fix that opened the inbox by relaxing
   * the seller guard would pass the specs above and fail these.
   */
  it.each([
    ['PENDING', SELLER_STATUS.PENDING],
    ['REJECTED', SELLER_STATUS.REJECTED],
    ['SUSPENDED', SELLER_STATUS.SUSPENDED],
    ['UNDER_REVIEW', SELLER_STATUS.UNDER_REVIEW],
  ])('a %s seller is still refused every selling surface', async (_label, status) => {
    const { token } = await sellerInState(status);
    const get = statusOf(token);

    expect(await get(SETTLEMENTS), 'settlement statement').toBe(403);
    expect(await get(BALANCE), 'payable balance').toBe(403);
    expect(await get(PAYOUTS), 'payouts').toBe(403);
    expect(await get(PRODUCTS), 'product list').toBe(403);
  });

  it('an APPROVED seller reaches the inbox AND the money', async () => {
    const { token } = await sellerInState(SELLER_STATUS.APPROVED);
    const get = statusOf(token);

    expect(await get(NOTIFICATIONS)).toBe(200);
    expect(await get(UNREAD)).toBe(200);
    expect(await get(SETTLEMENTS)).toBe(200);
    expect(await get(BALANCE)).toBe(200);
    expect(await get(PAYOUTS)).toBe(200);
  });

  /**
   * NOT BEING A SELLER IS A REFUSAL, NOT AN EMPTY LIST.
   *
   * Scoping the settlement guard to its own prefixes left the notification
   * mount reachable by anyone signed in — a customer got 200 and an empty
   * array, which reads as "you have no vendor notifications" rather than "this
   * is not your surface". `requireSellerIdentity` restores the refusal without
   * bringing back the status check that caused the original defect.
   */
  it('a CUSTOMER cannot reach the vendor inbox', async () => {
    const customer = await registerAndLogin();
    const get = statusOf(customer.token);

    expect(await get(NOTIFICATIONS)).toBe(403);
    expect(await get(UNREAD)).toBe(403);
  });

  it('an ADMIN cannot reach the vendor inbox, and keeps their own routes', async () => {
    const admin = await registerAndLogin();
    await makeUser({}); // noise
    const adminUser = await makeUser({ roles: [ROLES.ADMIN] });
    const signIn = await api()
      .post('/api/v1/auth/login')
      .send({ email: adminUser.email, password: 'TestPassword123' });
    expect(signIn.status).toBe(200);
    const adminToken = signIn.body.data.accessToken;

    expect(await statusOf(adminToken)(NOTIFICATIONS)).toBe(403);
    expect(await statusOf(adminToken)(UNREAD)).toBe(403);

    // ADMIN is not VENDOR, and that cuts both ways: their own console is intact.
    expect(await statusOf(adminToken)('/api/v1/admin/users?limit=5')).toBe(200);

    // The plain customer from above is unaffected by any of this.
    expect(await statusOf(admin.token)(NOTIFICATIONS)).toBe(403);
  });

  it('an unauthenticated caller gets 401, not 403', async () => {
    // 403 would confirm the surface exists to someone who has not signed in.
    expect((await api().get(NOTIFICATIONS)).status).toBe(401);
    expect((await api().get(UNREAD)).status).toBe(401);
    expect((await api().get(SETTLEMENTS)).status).toBe(401);
    expect((await api().get(PAYOUTS)).status).toBe(401);
  });
});
