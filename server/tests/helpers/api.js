import request from 'supertest';
import app from '../../src/app.js';
import { SELF_ASSIGNABLE_ROLES, ROLES } from '../../src/constants/roles.js';
import PlatformSetting, { SETTINGS_KEY } from '../../src/models/PlatformSetting.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';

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

/**
 * Open or close the affiliate programme, as the Super Admin switch does.
 *
 * Written straight to the settings document (and the cache dropped) so a test
 * about affiliates does not need an administrator account just to set the
 * scene. The switch itself is tested through the admin API.
 */
export async function setAffiliateProgrammeOpen(open) {
  await PlatformSetting.current();
  await PlatformSetting.updateOne(
    { key: SETTINGS_KEY },
    { $set: { 'affiliateProgramme.open': open } },
  );
  platformSettingsService.invalidate();
}

/**
 * Phase 3. Set business buyer verification settings (e.g. `{ enforced: true }`),
 * as the Super Admin switch does, straight to the settings document. OFF is
 * the default, so every test that does not call this sees legacy behaviour.
 */
export async function setB2bVerification(patch = {}) {
  await PlatformSetting.current();
  const $set = {};
  for (const [key, value] of Object.entries(patch)) $set[`b2bVerification.${key}`] = value;
  await PlatformSetting.updateOne({ key: SETTINGS_KEY }, { $set });
  platformSettingsService.invalidate();
}

/**
 * Create an account the one way an affiliate application is made: "Affiliate"
 * on the Create Account page. Opens the programme first.
 *
 * Returns the signed-in applicant and their PENDING application. The account
 * holds no affiliate role until an administrator approves it.
 */
export async function applyAsAffiliate({
  displayName,
  password = 'TestPass123',
  website,
  promotionMethod,
} = {}) {
  await setAffiliateProgrammeOpen(true);
  const email = uniqueEmail();

  const response = await api()
    .post('/api/v1/auth/register')
    .send({
      firstName: 'Api',
      lastName: 'Tester',
      email,
      password,
      affiliateApplication: {
        displayName: displayName ?? `Api Tester Affiliate ${email.split('@')[0]}`,
        ...(website !== undefined && { website }),
        ...(promotionMethod !== undefined && { promotionMethod }),
      },
    });

  if (response.status !== 201) {
    throw new Error(
      `applyAsAffiliate failed: ${response.status} ${JSON.stringify(response.body)}`,
    );
  }

  return {
    token: response.body.data.accessToken,
    user: response.body.data.user,
    email,
    password,
    affiliate: response.body.data.affiliate,
    affiliateId: response.body.data.affiliate.id,
    code: response.body.data.affiliate.referralCode,
  };
}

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
   * AFFILIATE: a role nobody can claim, and nobody gets by applying.
   *
   * An affiliate applies on the Create Account page, which opens a PENDING
   * application on a customer account and grants NO affiliate role; the role
   * comes with an administrator's approval. A test asking for an affiliate
   * therefore gets exactly what a real applicant has: a fresh account (made by
   * `applyAsAffiliate`, not the account registered above) and a PENDING
   * application. A test that needs an ACTIVE one has an administrator activate
   * it, the only way an affiliate becomes active in the product.
   */
  if (role === ROLES.AFFILIATE) {
    return applyAsAffiliate({ password });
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
