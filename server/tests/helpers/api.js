import request from 'supertest';
import app from '../../src/app.js';
import { SELF_ASSIGNABLE_ROLES, ROLES } from '../../src/constants/roles.js';

/**
 * HTTP-level test helpers.
 *
 * These drive the REAL Express app in-process — every middleware in the real
 * order: correlation id, helmet, CORS, body parsing, mongo-operator sanitising,
 * rate limiting, the router, then the central error handler. A service-level
 * spec cannot tell you that a route forgot `authenticate`; only this can.
 *
 * `app` is imported rather than a port being bound, which is why `src/app.js`
 * has always been kept separate from `src/server.js`.
 */

export const api = () => request(app);

let seq = 0;
const uniqueEmail = () => {
  seq += 1;
  return `api.${Date.now().toString(36)}.${seq}@example.test`;
};

/**
 * Register a real account through the real endpoint and return its token.
 *
 * Deliberately not a hand-minted JWT: signing a token in the test would skip
 * registration, password hashing and the token payload the app actually
 * issues, and would keep passing if any of those broke.
 *
 * @param {object} [options]
 * @param {string} [options.role]      Role to request at signup
 * @param {string} [options.password]
 * @returns {Promise<{token: string, user: object, email: string, password: string}>}
 */
export async function registerAndLogin({ role = 'CUSTOMER', password = 'TestPass123' } = {}) {
  const email = uniqueEmail();

  /**
   * VENDOR IS NOT CLAIMABLE AT SIGNUP, SO THIS DOES NOT CLAIM IT.
   *
   * Selling is a SellerProfile and an administrator's decision; the role is
   * granted by `POST /vendor/register`, at the moment the profile that gives it
   * meaning is created. Public registration refuses it with 422.
   *
   * A test asking for a seller therefore walks the same road a real one does —
   * register, become a seller, sign in again — rather than reaching for a
   * shortcut the product no longer has. Signing a token by hand here would skip
   * exactly the seam this project just spent a day fixing.
   */
  const claimable = SELF_ASSIGNABLE_ROLES.includes(role);

  const response = await api()
    .post('/api/v1/auth/register')
    .send({
      firstName: 'Api',
      lastName: 'Tester',
      email,
      password,
      ...(claimable ? { role } : {}),
    });

  if (response.status !== 201) {
    throw new Error(
      `registerAndLogin failed: ${response.status} ${JSON.stringify(response.body)}`,
    );
  }

  if (claimable) {
    return {
      token: response.body.data.accessToken,
      user: response.body.data.user,
      email,
      password,
    };
  }

  /**
   * AFFILIATE, BY THE SAME ROAD.
   *
   * The role is granted by `POST /affiliate/register`, in the transaction that
   * creates the AffiliateProfile. So a test affiliate registers, joins the
   * programme, and signs in again — and the profile it leaves behind is
   * PENDING, which is where a real applicant genuinely starts. A test that
   * needs an ACTIVE one has an administrator activate it, because that is the
   * only way an affiliate becomes active in the product.
   */
  if (role === ROLES.AFFILIATE) {
    const joined = await api()
      .post('/api/v1/affiliate/register')
      .set('Authorization', `Bearer ${response.body.data.accessToken}`)
      .send({ displayName: `Api Tester Affiliate ${email.split('@')[0]}` });

    if (joined.status !== 201) {
      throw new Error(
        `registerAndLogin could not join the affiliate programme: ${joined.status} ${JSON.stringify(joined.body)}`,
      );
    }

    // The token in hand predates the grant, exactly as in the seller case.
    const affiliateSignIn = await api().post('/api/v1/auth/login').send({ email, password });

    if (affiliateSignIn.status !== 200) {
      throw new Error(
        `registerAndLogin could not sign the new affiliate back in: ${affiliateSignIn.status} ${JSON.stringify(affiliateSignIn.body)}`,
      );
    }

    return {
      token: affiliateSignIn.body.data.accessToken,
      user: affiliateSignIn.body.data.user,
      email,
      password,
      // PENDING, as `/affiliate/register` leaves it.
      affiliate: joined.body.data.affiliate,
    };
  }

  if (role !== ROLES.VENDOR) {
    throw new Error(
      `registerAndLogin cannot grant ${role}: it is neither self-assignable nor obtainable through seller or affiliate registration.`,
    );
  }

  const seller = await api()
    .post('/api/v1/vendor/register')
    .set('Authorization', `Bearer ${response.body.data.accessToken}`)
    .send({
      businessName: `Api Tester Traders ${email.split('@')[0]}`,
      sellerType: 'WHOLESALER',
    });

  if (seller.status !== 201) {
    throw new Error(
      `registerAndLogin could not register a seller: ${seller.status} ${JSON.stringify(seller.body)}`,
    );
  }

  /**
   * Signing in again, because the token in hand predates the role.
   * `/vendor/register` adds VENDOR to the user document; it does not reissue
   * the caller's access token, and a token minted before the grant carries none
   * of the seller permissions the caller is about to need.
   */
  const signIn = await api().post('/api/v1/auth/login').send({ email, password });

  if (signIn.status !== 200) {
    throw new Error(
      `registerAndLogin could not sign the new seller back in: ${signIn.status} ${JSON.stringify(signIn.body)}`,
    );
  }

  return {
    token: signIn.body.data.accessToken,
    user: signIn.body.data.user,
    email,
    password,
    // The profile `/vendor/register` created, PENDING as that route leaves it.
    // Callers that want another status pass this user to `makeSeller`, which
    // updates this row rather than adding a second.
    seller: seller.body.data.seller,
  };
}

/** `authed(token).get('/api/v1/...')` — attaches the bearer header. */
export function authed(token) {
  const wrap = (method) => (url) => api()[method](url).set('Authorization', `Bearer ${token}`);
  return {
    get: wrap('get'),
    post: wrap('post'),
    patch: wrap('patch'),
    put: wrap('put'),
    delete: wrap('delete'),
  };
}
