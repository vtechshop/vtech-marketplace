import { describe, it, expect } from 'vitest';
import { ROLES, SELF_ASSIGNABLE_ROLES } from '../../src/constants/roles.js';
import { ACCOUNTS, PRODUCTS_A, PRODUCTS_B, demoProductDescription } from '../../scripts/seed-demo.js';
import { Actor } from '../../scripts/audit/apiClient.js';

/**
 * The demo seeder, and the reporting that hid its last failure.
 *
 * WHY THIS FILE EXISTS. `npm run seed:demo` is not only a convenience: the
 * browser suite's globalSetup runs it to build the entire E2E fixture, so a
 * seeder that cannot create a vendor takes every Playwright spec down with it —
 * zero specs executed, which is what happened. Two separate faults produced
 * that, and each gets a test here.
 *
 * The seller-identity rules themselves are NOT re-asserted here; they already
 * have a home in tests/integration/sellerIdentity.api.test.js, which proves
 * over the wire that VENDOR is refused at signup (422), that the helper reaches
 * it through /vendor/register instead, and that one account ends up with
 * exactly one profile. This file only guards the seeder's use of them.
 */

describe('the demo seed fixture asks for nothing a visitor cannot claim', () => {
  /**
   * THE REGRESSION, EXACTLY.
   *
   * Removing VENDOR from SELF_ASSIGNABLE_ROLES was correct and stays. What
   * broke is that the seeder went on asking /auth/register for it, earned a
   * 422, and fell over on the first vendor. A fixture entry naming a role no
   * visitor may claim is a bug in the fixture, and it should be caught here, in
   * a second, rather than fifteen minutes into a browser run.
   */
  it('names only self-assignable roles', () => {
    const unclaimable = Object.entries(ACCOUNTS)
      .filter(([, spec]) => spec.role && !SELF_ASSIGNABLE_ROLES.includes(spec.role))
      .map(([key, spec]) => `${key} asks for ${spec.role}`);

    expect(unclaimable).toEqual([]);
  });

  it('registers the vendor demo accounts as customers, because the role is granted later', () => {
    const vendors = Object.entries(ACCOUNTS).filter(([key]) => key.startsWith('vendor'));

    // If the demo ever stops shipping vendors, this test has stopped meaning
    // anything and should fail rather than pass vacuously.
    expect(vendors.length).toBeGreaterThan(0);

    for (const [key, spec] of vendors) {
      expect(spec.role, `${key} should sign up as a customer`).toBe(ROLES.CUSTOMER);
    }
  });

  it('does not name VENDOR anywhere in the fixture', () => {
    expect(Object.values(ACCOUNTS).map((spec) => spec.role)).not.toContain(ROLES.VENDOR);
  });

  /**
   * The fixture is exported so the assertions above can read it. That only
   * works while importing the module stays free of side effects — an
   * unguarded main() would have connected to a database to run this file.
   */
  it('is importable without seeding anything', () => {
    expect(Object.keys(ACCOUNTS).length).toBeGreaterThan(0);
    expect(ACCOUNTS.admin?.email).toBeTruthy();
  });
});

/**
 * Wording about HOW data was made, which a shopper must never read.
 *
 * Every demo product used to be described as "<name> — seeded for the end-to-end
 * audit.", and the storefront printed it under "About this product" on every
 * page. The browser suite checks the rendered page (tests/e2e/specs/01-public);
 * this catches the same leak at its source, in a second, without a browser.
 */
const INTERNAL_WORDING =
  /\bseed(ed|ing)?\b|\baudit\b|end-to-end|\be2e\b|\bdebug\b|test data|lorem ipsum|placeholder|example\.invalid|provider unavailable/i;

describe('demo products tell a shopper nothing about how they were made', () => {
  const products = [...PRODUCTS_A, ...PRODUCTS_B];

  it('ships demo products at all', () => {
    expect(products.length).toBeGreaterThan(0);
  });

  /** A pattern that matched nothing would make the test below pass vacuously. */
  it('recognises the wording that actually leaked', () => {
    expect(INTERNAL_WORDING.test('ProDrill 18V Cordless Drill — seeded for the end-to-end audit.')).toBe(true);
    expect(INTERNAL_WORDING.test('Journey product (seeded: media provider unavailable)')).toBe(true);
  });

  it('keeps internal wording out of every storefront-facing text the seed writes', () => {
    const leaks = products.flatMap((spec) =>
      [
        ['name', spec.name],
        ['brand', spec.brand],
        ['description', demoProductDescription(spec)],
      ]
        .filter(([, text]) => INTERNAL_WORDING.test(text))
        .map(([field, text]) => `${spec.sku} ${field}: ${text}`),
    );

    expect(leaks).toEqual([]);
  });

  it('still gives every product a description of its own', () => {
    for (const spec of products) {
      const description = demoProductDescription(spec);
      expect(description, spec.sku).toContain(spec.name);
      expect(description.length, spec.sku).toBeGreaterThan(spec.name.length);
    }
  });
});

/**
 * An Actor whose transport is a list instead of a network.
 *
 * `request` is the single seam every verb goes through, so replacing it on one
 * instance intercepts login and register alike, and the classification below is
 * tested without a server, a database or a port.
 */
function scriptedActor(...responses) {
  const actor = new Actor('scripted');
  const calls = [];

  actor.request = async (method, path) => {
    calls.push(`${method} ${path}`);
    const next = responses.shift();
    if (!next) throw new Error(`unscripted call: ${method} ${path}`);
    return {
      status: next.status,
      ok: next.status >= 200 && next.status < 300,
      body: next.body ?? null,
      text: '',
      code: next.body?.code ?? null,
      headers: undefined,
      networkError: null,
      record: {},
    };
  };

  return { actor, calls };
}

const withToken = (token) => ({ status: 200, body: { data: { accessToken: token, user: { email: 'a@b.c' } } } });

describe('registerOrLogin says which road it took', () => {
  it('reports SIGNED_IN when the account was already there', async () => {
    const { actor, calls } = scriptedActor(withToken('existing-token'));

    const result = await actor.registerOrLogin({ email: 'a@b.c', password: 'pw' });

    expect(result.outcome).toBe('SIGNED_IN');
    expect(result.created).toBe(false);
    expect(actor.accessToken).toBe('existing-token');
    // Login first, and no registration attempted: that is the rate-limit
    // behaviour the docblock promises.
    expect(calls).toEqual(['POST /auth/login']);
  });

  it('reports REGISTERED when it created the account', async () => {
    const { actor, calls } = scriptedActor(
      { status: 401, body: { message: 'Invalid credentials' } },
      { status: 201, body: { data: { accessToken: 'fresh-token', user: { email: 'a@b.c' } } } },
    );

    const result = await actor.registerOrLogin({ email: 'a@b.c', password: 'pw' });

    expect(result.outcome).toBe('REGISTERED');
    expect(result.created).toBe(true);
    expect(actor.accessToken).toBe('fresh-token');
    expect(calls).toEqual(['POST /auth/login', 'POST /auth/register']);
  });

  /**
   * A 409 means the email is taken, so the account really does exist and it was
   * the SIGN-IN that failed — a changed password, a locked account. That is a
   * different problem from the one below and needs a different fix.
   */
  it('reports LOGIN_FAILED when the email is taken but the password does not match', async () => {
    const { actor } = scriptedActor(
      { status: 401, body: { message: 'Invalid credentials' } },
      { status: 409, body: { message: 'An account with this email already exists' } },
    );

    const result = await actor.registerOrLogin({ email: 'a@b.c', password: 'pw' });

    expect(result.outcome).toBe('LOGIN_FAILED');
    expect(result.created).toBe(false);
    expect(actor.accessToken).toBeNull();
  });

  /**
   * THE MISREPORT THAT COST THE DIAGNOSIS.
   *
   * This is the shape of the failure the seeder actually hit: a brand-new
   * in-memory database, a 422 from /auth/register, and a previous version that
   * called it "signed in (existed)" — which described an account that had never
   * been created, on a database that had never been used.
   */
  it('reports REGISTRATION_REFUSED for a 422, and never calls it an existing account', async () => {
    const { actor } = scriptedActor(
      { status: 401, body: { message: 'Invalid credentials' } },
      {
        status: 422,
        body: {
          message: 'Request validation failed',
          errors: [{ field: 'body.role', message: 'Invalid option: expected one of "CUSTOMER"|"B2B_BUYER"|"AFFILIATE"' }],
        },
      },
    );

    const result = await actor.registerOrLogin({ email: 'a@b.c', password: 'pw', role: 'VENDOR' });

    expect(result.outcome).toBe('REGISTRATION_REFUSED');
    expect(result.outcome).not.toBe('SIGNED_IN');
    expect(result.created).toBe(false);
    expect(actor.accessToken).toBeNull();
    // The response that decided it travels with the verdict, so the caller can
    // print the real reason instead of guessing at one.
    expect(result.response.status).toBe(422);
    expect(result.register.body.errors[0].field).toBe('body.role');
  });
});
