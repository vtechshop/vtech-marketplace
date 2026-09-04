import request from 'supertest';
import app from '../../src/app.js';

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

  const response = await api()
    .post('/api/v1/auth/register')
    .send({
      firstName: 'Api',
      lastName: 'Tester',
      email,
      password,
      role,
    });

  if (response.status !== 201) {
    throw new Error(
      `registerAndLogin failed: ${response.status} ${JSON.stringify(response.body)}`,
    );
  }

  return {
    token: response.body.data.accessToken,
    user: response.body.data.user,
    email,
    password,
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
