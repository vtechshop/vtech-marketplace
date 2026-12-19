/**
 * Demo data for the end-to-end audit.
 *
 *   npm run seed:demo
 *
 * Everything here goes through the REAL API wherever an endpoint exists, so a
 * seed that succeeds is itself the first piece of audit evidence: it proves
 * registration, seller onboarding, verification review, product creation,
 * moderation and stock adjustment actually work over the wire, with their
 * guards in place. The few direct model writes are listed at the end of the
 * run under DIRECT MODEL WRITES, with the reason each one had no API path.
 *
 * IDEMPOTENT. Re-running signs in as the accounts it already created, skips
 * categories and products that exist, and leaves unrelated data alone. It
 * never drops a collection.
 *
 * REFUSES to run with NODE_ENV=production.
 *
 * REFUSES to run against anything that is not on this machine. The accounts
 * below share one password, written a few lines down, and the administrator's
 * is reset to it. `NODE_ENV` says nothing about where the database is — a
 * development `.env` can hold the address of a hosted cluster — so the database
 * address and the API address are both checked, and both must be loopback.
 * See `src/utils/localTarget.js`.
 */

import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../src/config/database.js';
import User from '../src/models/User.js';
import SellerDocument from '../src/models/SellerDocument.js';
import SellerProfile from '../src/models/SellerProfile.js';
import Product from '../src/models/Product.js';
import Inventory from '../src/models/Inventory.js';
import { ROLES, SELF_ASSIGNABLE_ROLES } from '../src/constants/roles.js';
import env from '../src/config/env.js';
import { assertLocalHttpUrl, assertLocalMongoUri, NotLocalTargetError } from '../src/utils/localTarget.js';
import { Actor, apiIsUp, evidence, DEFAULT_BASE } from './audit/apiClient.js';
import { writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { gstinCheckCharacter } from '../src/modules/shared/fieldRules.js';

/* -------------------------------------------------------------------------- */
/* Guards                                                                     */
/* -------------------------------------------------------------------------- */

if (process.env.NODE_ENV === 'production') {
  console.error('seed:demo refuses to run with NODE_ENV=production.');
  process.exit(1);
}

/**
 * Both places this script writes to must be this machine: the database it
 * connects to directly, and the API it registers the demo accounts through.
 *
 * Exported so the rule can be tested without a database. Throws; it never
 * prints or returns either address.
 */
export function assertSeedTargetsAreLocal({ mongoUri, apiBase } = {}) {
  assertLocalMongoUri(mongoUri, 'seed:demo');
  assertLocalHttpUrl(apiBase, 'seed:demo', 'AUDIT_API_BASE');
}

const PASSWORD = 'Str0ngPassword1';
const directWrites = [];
const notes = [];

function note(message) {
  notes.push(message);
  console.log(`  · ${message}`);
}

function directWrite(what, why) {
  directWrites.push({ what, why });
  console.log(`  ! DIRECT MODEL WRITE: ${what} — ${why}`);
}

function step(title) {
  console.log(`\n─── ${title} ${'─'.repeat(Math.max(0, 60 - title.length))}`);
}

/**
 * GET /vendor/me answers 200 with `{ seller: null, isSeller: false }` when the
 * account has no seller profile — a deliberate "no" rather than a 404. So the
 * seller is whatever carries an id, and nothing else.
 */
function pickSeller(response) {
  if (!response?.ok) return null;
  const seller = response.body?.data?.seller;
  return seller && (seller.id ?? seller._id) ? seller : null;
}

/** Fails loudly: a seed that half-works produces an audit that lies. */
function must(response, what) {
  if (!response.ok) {
    throw new Error(
      `${what} failed: HTTP ${response.status} ${response.code ?? ''} ` +
        `${JSON.stringify(response.body?.message ?? response.body ?? response.networkError)}` +
        `${response.body?.errors ? ' ' + JSON.stringify(response.body.errors) : ''}`,
    );
  }
  return response.body?.data;
}

/* -------------------------------------------------------------------------- */
/* Fixtures                                                                   */
/* -------------------------------------------------------------------------- */

/**
 * THE VENDOR AND AFFILIATE ACCOUNTS ASK FOR `CUSTOMER`, AND THAT IS NOT AN
 * OVERSIGHT.
 *
 * Public registration grants only what a visitor may claim, and VENDOR is not
 * on that list: selling is a SellerProfile and an administrator's decision, not
 * a checkbox at signup — `constants/roles.js` explains why at length. So these
 * five accounts are ordinary customers at the moment they are created, and
 * `onboardVendor` turns each one into a seller afterwards through
 * POST /vendor/register, which is the only thing that grants the role.
 *
 * The two affiliate accounts apply the one way anybody can: "Affiliate" on the
 * Create Account page, i.e. /auth/register with an `affiliateApplication`. That
 * makes a customer account with a PENDING application and no affiliate role;
 * the affiliate step below has an administrator approve one of them. The
 * programme is opened for the Accounts step and put back afterwards.
 *
 * One user, one seller profile, one identity: the account registered here is
 * the same account that gains the role, so nothing is duplicated.
 */
export const ACCOUNTS = {
  admin: { email: 'audit.admin@example.com', firstName: 'Ava', lastName: 'Admin' },
  vendorA: { email: 'audit.vendor.a@example.com', firstName: 'Vikram', lastName: 'Rao', role: 'CUSTOMER' },
  vendorB: { email: 'audit.vendor.b@example.com', firstName: 'Bhavna', lastName: 'Shah', role: 'CUSTOMER' },
  vendorPending: { email: 'audit.vendor.pending@example.com', firstName: 'Priya', lastName: 'New', role: 'CUSTOMER' },
  vendorSuspended: { email: 'audit.vendor.susp@example.com', firstName: 'Suresh', lastName: 'Halt', role: 'CUSTOMER' },
  vendorRejected: { email: 'audit.vendor.rej@example.com', firstName: 'Rekha', lastName: 'Denied', role: 'CUSTOMER' },
  customer: { email: 'audit.customer@example.com', firstName: 'Chitra', lastName: 'Kumar', role: 'CUSTOMER' },
  customer2: { email: 'audit.customer2@example.com', firstName: 'Deepak', lastName: 'Menon', role: 'CUSTOMER' },
  b2bBuyer: { email: 'audit.b2b@example.com', firstName: 'Bala', lastName: 'Procure', role: 'B2B_BUYER' },
  affiliate: {
    email: 'audit.affiliate@example.com',
    firstName: 'Anita',
    lastName: 'Link',
    role: 'CUSTOMER',
    affiliateApplication: { displayName: 'Anita Link', promotionMethod: 'Audit seed' },
  },
  affiliate2: {
    email: 'audit.affiliate2@example.com',
    firstName: 'Arun',
    lastName: 'Ref',
    role: 'CUSTOMER',
    affiliateApplication: { displayName: 'Arun Ref', promotionMethod: 'Audit seed' },
  },
};

/** root → level 1 → level 2, with four leaves. */
const CATEGORY_TREE = [
  { key: 'root', name: 'Industrial Supplies', parent: null },
  { key: 'l1a', name: 'Power Tools', parent: 'root' },
  { key: 'l1b', name: 'Safety Equipment', parent: 'root' },
  { key: 'l2a', name: 'Cordless Drills', parent: 'l1a' },
  { key: 'l2b', name: 'Angle Grinders', parent: 'l1a' },
  { key: 'l2c', name: 'Head Protection', parent: 'l1b' },
  { key: 'l2d', name: 'Hand Protection', parent: 'l1b' },
];

/**
 * Money is INTEGER MINOR UNITS throughout — paise, never rupees, never a float.
 * ₹4,999.00 is 499900.
 */
export const PRODUCTS_A = [
  {
    sku: 'AUD-A-DRILL-01', name: 'ProDrill 18V Cordless Drill', brand: 'ProLine', cat: 'l2a',
    channels: ['B2C', 'B2B'], publish: true, stock: 120,
    b2c: { mrp: 999900, retailPrice: 849900, offerPrice: 799900, taxRateBasisPoints: 1800, returnAvailable: true, returnWindowDays: 7 },
    b2b: { wholesalePrice: 699900, moq: 10, tierPrices: [{ minQuantity: 10, maxQuantity: 49, unitPrice: 699900 }, { minQuantity: 50, maxQuantity: null, unitPrice: 649900 }], leadTimeDays: 7, readyStock: true },
  },
  {
    sku: 'AUD-A-DRILL-02', name: 'ProDrill 12V Compact Drill', brand: 'ProLine', cat: 'l2a',
    channels: ['B2C', 'B2B'], publish: true, stock: 60,
    b2c: { mrp: 649900, retailPrice: 599900, taxRateBasisPoints: 1800 },
    b2b: { wholesalePrice: 499900, moq: 20, leadTimeDays: 5, readyStock: true },
  },
  {
    sku: 'AUD-A-GRIND-01', name: 'CutMaster 850W Angle Grinder', brand: 'CutMaster', cat: 'l2b',
    channels: ['B2C'], publish: true, stock: 40,
    b2c: { mrp: 449900, retailPrice: 399900, offerPrice: 379900, taxRateBasisPoints: 1800 },
  },
  {
    sku: 'AUD-A-GRIND-02', name: 'CutMaster 1200W Heavy Grinder', brand: 'CutMaster', cat: 'l2b',
    channels: ['B2B'], publish: true, stock: 200,
    b2b: { wholesalePrice: 589900, moq: 5, leadTimeDays: 10, readyStock: false, madeToOrder: true },
  },
  {
    sku: 'AUD-A-HELM-01', name: 'GuardPro Safety Helmet', brand: 'GuardPro', cat: 'l2c',
    channels: ['B2C', 'B2B'], publish: true, stock: 500,
    b2c: { mrp: 89900, retailPrice: 74900, offerPrice: 69900, taxRateBasisPoints: 500 },
    b2b: { wholesalePrice: 54900, moq: 50, tierPrices: [{ minQuantity: 50, maxQuantity: 199, unitPrice: 54900 }, { minQuantity: 200, maxQuantity: null, unitPrice: 49900 }], readyStock: true },
  },
  {
    sku: 'AUD-A-HELM-02', name: 'GuardPro Vented Helmet', brand: 'GuardPro', cat: 'l2c',
    channels: ['B2C'], publish: true, stock: 3,
    b2c: { mrp: 109900, retailPrice: 99900, taxRateBasisPoints: 500 },
  },
  {
    sku: 'AUD-A-GLOVE-01', name: 'GripSafe Cut-Resistant Gloves', brand: 'GripSafe', cat: 'l2d',
    channels: ['B2C', 'B2B'], publish: true, stock: 1000,
    b2c: { mrp: 49900, retailPrice: 39900, taxRateBasisPoints: 500 },
    b2b: { wholesalePrice: 24900, moq: 100, readyStock: true },
  },
  {
    sku: 'AUD-A-GLOVE-02', name: 'GripSafe Nitrile Gloves (Box)', brand: 'GripSafe', cat: 'l2d',
    channels: ['B2C'], publish: true, stock: 2,
    b2c: { mrp: 129900, retailPrice: 119900, taxRateBasisPoints: 500 },
  },
  {
    sku: 'AUD-A-DRAFT-01', name: 'Unreleased Impact Wrench', brand: 'ProLine', cat: 'l2a',
    channels: ['B2C'], publish: false, stock: 0,
    b2c: { mrp: 1499900, retailPrice: 1399900, taxRateBasisPoints: 1800 },
  },
  {
    sku: 'AUD-A-DRAFT-02', name: 'Unreleased Bulk Visor Pack', brand: 'GuardPro', cat: 'l2c',
    channels: ['B2B'], publish: false, stock: 0,
    b2b: { wholesalePrice: 399900, moq: 25 },
  },
];

export const PRODUCTS_B = [
  {
    sku: 'AUD-B-DRILL-01', name: 'RivalTech Hammer Drill', brand: 'RivalTech', cat: 'l2a',
    channels: ['B2C', 'B2B'], publish: true, stock: 80,
    b2c: { mrp: 899900, retailPrice: 799900, taxRateBasisPoints: 1800 },
    b2b: { wholesalePrice: 649900, moq: 10, readyStock: true },
  },
  {
    sku: 'AUD-B-HELM-01', name: 'RivalTech Industrial Helmet', brand: 'RivalTech', cat: 'l2c',
    channels: ['B2C'], publish: true, stock: 150,
    b2c: { mrp: 79900, retailPrice: 69900, taxRateBasisPoints: 500 },
  },
  {
    sku: 'AUD-B-GLOVE-01', name: 'RivalTech Welding Gloves', brand: 'RivalTech', cat: 'l2d',
    channels: ['B2C', 'B2B'], publish: true, stock: 300,
    b2c: { mrp: 59900, retailPrice: 49900, taxRateBasisPoints: 500 },
    b2b: { wholesalePrice: 32900, moq: 60, readyStock: true },
  },
];

/* -------------------------------------------------------------------------- */
/* Building blocks                                                            */
/* -------------------------------------------------------------------------- */

/**
 * ADMIN is the one account with no API path — it is absent from
 * SELF_ASSIGNABLE_ROLES precisely so it cannot be claimed over HTTP. This
 * mirrors scripts/create-admin.js, which is the sanctioned bootstrap.
 */
async function ensureAdminAccount() {
  const { email, firstName, lastName } = ACCOUNTS.admin;
  const existing = await User.findOne({ email });

  if (existing) {
    if (!existing.roles.includes(ROLES.ADMIN)) {
      existing.roles.push(ROLES.ADMIN);
      existing.tokenVersion += 1;
      await existing.save();
    }
    // Reset the password so a re-run is deterministic even if it was changed.
    existing.password = PASSWORD;
    await existing.save();
    note(`admin ${email} already existed (password reset for determinism)`);
    return existing;
  }

  directWrite(
    `User(${email}) with roles:[ADMIN]`,
    'ADMIN is excluded from SELF_ASSIGNABLE_ROLES, so no registration endpoint can create it',
  );

  return User.create({
    firstName,
    lastName,
    email,
    password: PASSWORD,
    roles: [ROLES.ADMIN],
    emailVerifiedAt: new Date(),
  });
}

/**
 * One demo account: signed in if it already exists, registered if it does not.
 *
 * FOUR OUTCOMES, FOUR MESSAGES. "Registered", "was already there", "the account
 * exists but the password does not match" and "registration itself was refused"
 * are four different problems with four different fixes. Collapsing them into
 * `created ? 'registered' : 'signed in (existed)'` is how a 422 against an
 * empty database came to be reported as a pre-existing account, which sent the
 * reader looking for stale data that had never been written. Nothing here
 * continues without a token.
 */
async function ensureAccount(key) {
  const spec = ACCOUNTS[key];

  /**
   * Fail on the fixture, not five frames later on an HTTP status. A role public
   * registration cannot grant is a bug in THIS file: an account either belongs
   * to a self-assignable role, or it is granted one by the endpoint that
   * creates the thing behind it — as the vendors are, by /vendor/register.
   */
  if (spec.role && !SELF_ASSIGNABLE_ROLES.includes(spec.role)) {
    throw new Error(
      `${key} asks public registration for ${spec.role}, which no visitor may claim ` +
        `(self-assignable: ${SELF_ASSIGNABLE_ROLES.join(', ')}). Register the account as ` +
        `CUSTOMER and let the endpoint that owns the role grant it — a seller is made by ` +
        `POST /vendor/register, never by /auth/register.`,
    );
  }

  const actor = new Actor(key);
  const { outcome, response } = await actor.registerOrLogin({ ...spec, password: PASSWORD });

  const detail = () =>
    `HTTP ${response.status} ` +
    `${JSON.stringify(response.body?.message ?? response.body ?? response.networkError)}` +
    `${response.body?.errors ? ' ' + JSON.stringify(response.body.errors) : ''}`;

  if (outcome === 'REGISTERED') {
    note(`${key}: ${spec.email} registered`);
  } else if (outcome === 'SIGNED_IN') {
    note(`${key}: ${spec.email} signed in (already existed)`);
  } else if (outcome === 'LOGIN_FAILED') {
    throw new Error(
      `${key}: ${spec.email} already exists, but the seed could not sign in — ${detail()}. ` +
        `The stored password differs from the one this seed uses; remove the account or reset it.`,
    );
  } else {
    throw new Error(`${key}: registration refused for ${spec.email} — ${detail()}`);
  }

  if (!actor.accessToken) {
    throw new Error(
      `${key}: ${outcome}, but no access token came back. Refusing to continue without one.`,
    );
  }

  return actor;
}

async function ensureCategories(admin) {
  const existing = must(await admin.get('/admin/categories', { query: { limit: 100 } }), 'list categories');
  const list = Array.isArray(existing) ? existing : (existing.categories ?? existing.items ?? []);
  const byName = new Map(list.map((c) => [c.name, c]));
  const ids = {};

  for (const node of CATEGORY_TREE) {
    const found = byName.get(node.name);
    if (found) {
      ids[node.key] = found.id ?? found._id;
      continue;
    }
    const body = { name: node.name };
    if (node.parent) body.parent = ids[node.parent];
    const data = must(await admin.post('/admin/categories', body), `create category ${node.name}`);
    const category = data.category ?? data;
    ids[node.key] = category.id ?? category._id;
  }

  note(`categories ready: ${CATEGORY_TREE.length} nodes, depth 3 (root → level 1 → level 2)`);
  return ids;
}

/**
 * Seller documents land in PRIVATE Cloudinary delivery. With no Cloudinary
 * credentials configured the upload endpoint cannot succeed, so the API path is
 * attempted first (its failure is recorded as evidence) and the document row is
 * then written directly, because verification submission requires both the GST
 * certificate and the PAN card (`VERIFICATION_REQUIREMENTS` in seller.service.js).
 */
async function ensureSellerDocument(sellerId, vendorActor, type = 'GST_CERTIFICATE') {
  const existing = await SellerDocument.findOne({ seller: sellerId, type, deletedAt: null });
  if (existing) return existing;

  const file = type === 'PAN_CARD' ? 'pan' : 'gst';

  // A one-pixel PNG, so the magic-byte check has real bytes to inspect.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
    'base64',
  );
  const form = new FormData();
  form.append('file', new Blob([png], { type: 'image/png' }), `${file}.png`);
  form.append('type', type);
  const attempted = await vendorActor.request('POST', '/vendor/documents', { raw: form });

  if (attempted.ok) {
    note(`seller document ${type} uploaded through POST /vendor/documents`);
    return SellerDocument.findOne({ seller: sellerId, type, deletedAt: null });
  }

  directWrite(
    `SellerDocument(seller=${sellerId}, type=${type})`,
    `POST /vendor/documents returned ${attempted.status} ${attempted.code ?? ''} ` +
      '(Cloudinary is not configured locally) and submitVerification requires the GST certificate and the PAN card',
  );

  return SellerDocument.create({
    seller: sellerId,
    type,
    label: 'Audit seed placeholder',
    // The model stores a storage handle and deliberately no URL.
    storage: {
      publicId: `audit-seed/${sellerId}/${file}`,
      resourceType: 'image',
      format: 'png',
      bytes: png.length,
      originalFilename: `${file}.png`,
      visibility: 'PRIVATE',
    },
    uploadedBy: vendorActor.user?.id ?? vendorActor.user?._id,
  });
}

/**
 * The details a seller must have filled in before asking to be reviewed — the
 * FIELD half of `VERIFICATION_REQUIREMENTS` (seller.service.js). Made-up, and
 * well-formed only so the formats validate: `example.com` mail, a PAN of the
 * right shape (AAAAA9999A) and a GSTIN built from it, with Tamil Nadu's state
 * code to match the seed address. Distinct per seller, from its label.
 */
function demoVerificationDetails(vendor) {
  const label = String(vendor.label ?? 'seller');
  const digits = String([...label].reduce((sum, char) => (sum * 31 + char.charCodeAt(0)) % 10000, 7)).padStart(4, '0');
  const panNumber = `AUDTS${digits}Z`;
  return {
    contactPerson: 'Operations desk',
    businessEmail: `${label.toLowerCase()}.business@example.com`,
    businessPhone: '+91 98400 00000',
    // The 15th character is a checksum the GSTIN rule verifies (shared/fieldRules.js).
    gstNumber: `33${panNumber}1Z${gstinCheckCharacter(`33${panNumber}1Z`)}`,
    panNumber,
  };
}

/**
 * Full onboarding through the API: profile → channels → verification details →
 * documents → verification → admin review.
 *
 * @param {'APPROVE'|'REJECT'|'SUBMIT_ONLY'|'PROFILE_ONLY'} outcome
 */
async function onboardVendor(vendor, admin, { businessName, outcome }) {
  let seller = pickSeller(await vendor.get('/vendor/me'));

  /**
   * FINDING-01. A SUSPENDED seller is invisible to their own GET /vendor/me:
   * attachSellerContext skips the attach for SUSPENDED (sellerContext.js:93)
   * and getMySeller then answers `{ seller: null, isSeller: false }`, while
   * POST /vendor/register answers 409 "already registered as a seller". The
   * seed reads the profile (READ ONLY, no write) to get past the contradiction.
   */
  if (!seller) {
    const existing = await SellerProfile.findOne({ user: vendor.user?.id ?? vendor.user?._id })
      .select('_id status')
      .lean();
    if (existing) {
      note(
        `${vendor.label}: GET /vendor/me reported "not a seller" but SellerProfile ` +
          `${existing._id} exists with status ${existing.status} (FINDING-01)`,
      );
      return { sellerId: existing._id, status: existing.status, finding: 'FINDING-01' };
    }
  }

  if (!seller) {
    const data = must(
      await vendor.post('/vendor/register', {
        businessName,
        sellerType: 'MANUFACTURER',
        businessType: 'Industrial tools',
        contactPerson: 'Operations desk',
        businessPhone: '+91 98400 00000',
        yearsInBusiness: 6,
        address: { line1: '12 Industrial Estate', city: 'Coimbatore', state: 'Tamil Nadu', country: 'India', pincode: '641004' },
        sellingChannels: ['B2C', 'B2B'],
      }),
      `vendor register (${businessName})`,
    );
    seller = data.seller ?? data;

    /**
     * NO RE-LOGIN HERE, deliberately.
     *
     * The token in hand predates the VENDOR grant, and it keeps working:
     * `authenticate` loads the user on every request and derives permissions
     * from the roles it finds there (middleware/authenticate.js), and
     * /vendor/register adds the role without bumping `tokenVersion`. The very
     * next call, PUT /vendor/channels, is a seller route and succeeds on this
     * same token — which `vendor.api.test.js` asserts directly. Signing in
     * again would spend rate-limit budget to obtain a token no better than the
     * one already held.
     */
  }

  const sellerId = seller.id ?? seller._id;
  if (outcome === 'PROFILE_ONLY') {
    note(`${vendor.label}: profile created, left at ${seller.status}`);
    return { sellerId, status: seller.status };
  }

  must(await vendor.put('/vendor/channels', { sellingChannels: ['B2C', 'B2B'] }), 'set channels');

  if (seller.status === 'PENDING' || seller.status === 'CHANGES_REQUIRED' || seller.status === 'REJECTED') {
    must(await vendor.patch('/vendor/profile', demoVerificationDetails(vendor)), 'complete verification details');
    await ensureSellerDocument(sellerId, vendor, 'GST_CERTIFICATE');
    await ensureSellerDocument(sellerId, vendor, 'PAN_CARD');
    /**
     * Every status that reaches here is one the server accepts a submission
     * from (`SUBMITTABLE` in seller.service.js), with everything it asks for
     * supplied above — so ANY refusal is a real failure, and is surfaced with
     * the server's own words. Tolerating a 400 here is what hid a new
     * verification requirement: every seller silently stayed PENDING and the
     * seed failed two steps later on "still under review".
     */
    must(await vendor.post('/vendor/verification/submit', { note: 'Audit seed submission', acceptSellerTerms: true }), 'submit verification');
  }

  if (outcome === 'SUBMIT_ONLY') {
    const after = pickSeller(await vendor.get('/vendor/me'));
    note(`${vendor.label}: left at ${after?.status}`);
    return { sellerId, status: after?.status };
  }

  const queue = must(
    await admin.get('/admin/sellers/verifications', { query: { limit: 100 } }),
    'list verification queue',
  );
  const rows = Array.isArray(queue) ? queue : (queue.verifications ?? queue.items ?? []);
  const pending = rows.find((row) => String(row.seller?.id ?? row.seller?._id ?? row.seller) === String(sellerId));

  if (pending) {
    must(
      await admin.post(`/admin/sellers/verifications/${pending.id ?? pending._id}/review`, {
        decision: outcome === 'REJECT' ? 'REJECTED' : 'APPROVED',
        reviewNote: 'Audit seed decision',
      }),
      'review verification',
    );
  }

  const after = pickSeller(await vendor.get('/vendor/me'));
  const status = after?.status;
  note(`${vendor.label}: seller ${sellerId} → ${status}`);
  return { sellerId, status };
}

/**
 * What a shopper reads under "About this product" on a demo listing.
 *
 * Built from the listing's own facts — name, brand, category — and nothing about
 * how the row came to exist. It used to end "— seeded for the end-to-end audit.",
 * which put an internal note on every storefront product page;
 * tests/unit/demoSeed.test.js keeps that kind of wording out.
 *
 * Only products this seed CREATES get it. An existing row is left alone, and not
 * by oversight: editing a published product through the vendor API returns it to
 * DRAFT for re-review (`demoteIfPublished` in services/product.service.js), so
 * "refreshing" the copy here would unpublish the whole demo catalogue.
 */
export function demoProductDescription(spec) {
  const category = CATEGORY_TREE.find((node) => node.key === spec.cat)?.name;
  return category
    ? `${spec.name} by ${spec.brand}, listed under ${category}.`
    : `${spec.name} by ${spec.brand}.`;
}

async function ensureProducts(vendor, admin, categoryIds, specs) {
  const listed = must(await vendor.get('/vendor/products', { query: { limit: 60 } }), 'list vendor products');
  const rows = Array.isArray(listed) ? listed : (listed.products ?? listed.items ?? []);
  const bySku = new Map(rows.map((p) => [p.sku, p]));
  const created = [];

  for (const spec of specs) {
    let product = bySku.get(spec.sku);

    if (!product) {
      const body = {
        name: spec.name,
        sku: spec.sku,
        brand: spec.brand,
        category: categoryIds[spec.cat],
        description: demoProductDescription(spec),
        shortDescription: spec.name,
        channels: spec.channels,
        inventoryMode: 'SHARED',
      };
      if (spec.b2c) body.b2c = spec.b2c;
      if (spec.b2b) body.b2b = spec.b2b;

      const data = must(await vendor.post('/vendor/products', body), `create product ${spec.sku}`);
      product = data.product ?? data;
    }

    const productId = product.id ?? product._id;

    /**
     * validateForSubmission requires at least one image, and the only way to
     * add one is POST /vendor/products/:id/media, which streams to Cloudinary.
     * With no Cloudinary credentials that endpoint cannot succeed locally, so
     * the asset row is written directly. The submit → review → publish path
     * itself still runs entirely through the API.
     */
    if (spec.publish) {
      const doc = await Product.findById(productId).select('media').lean();
      if (!doc?.media?.length) {
        directWrite(
          `Product(${spec.sku}).media[0]`,
          'POST /vendor/products/:id/media streams to Cloudinary, which is not configured locally, ' +
            'and validateForSubmission refuses a product with no image',
        );
        await Product.updateOne(
          { _id: productId },
          {
            $push: {
              media: {
                /**
                 * Served by the app, not by a third party.
                 *
                 * This was a `placehold.co` URL, which fails behind an ad
                 * blocker, on an offline laptop, or through a corporate proxy.
                 * `ProductImage` falls back to a plain tile when an image
                 * fails, but a tile is still not a picture of the product.
                 * `scripts/seed-product-images.mjs` draws these from the
                 * product's own category; run it to (re)generate.
                 */
                url: `/products/${spec.sku.toLowerCase()}.svg`,
                publicId: `audit-seed/products/${spec.sku}`,
                kind: 'IMAGE',
                alt: spec.name,
                position: 0,
                visibility: 'PUBLIC',
              },
            },
          },
        );
      }
    }

    if (spec.publish && product.status !== 'PUBLISHED') {
      if (product.status === 'DRAFT') {
        must(await vendor.post(`/vendor/products/${productId}/submit`, {}), `submit ${spec.sku}`);
      }
      const review = await admin.post(`/admin/products/${productId}/review`, {
        decision: 'APPROVED',
        reviewNote: 'Audit seed approval',
      });
      if (!review.ok && review.status !== 400) must(review, `approve ${spec.sku}`);
    }

    if (spec.stock > 0) {
      /**
       * The target is AVAILABLE stock, not on-hand. Re-running the seed after
       * an audit has placed orders means units are already reserved, and the
       * API correctly refuses to set on-hand below what is reserved — so the
       * absolute figure has to carry those reservations with it.
       */
      const current = await Inventory.findOne({ product: productId }).lean();
      const reserved = current?.buckets?.ALL?.reserved ?? 0;
      must(
        await vendor.post(`/vendor/inventory/${productId}/adjust`, {
          setTo: reserved + spec.stock,
          reason: 'Audit seed opening stock',
        }),
        `stock ${spec.sku}`,
      );
      if (reserved > 0) {
        note(`${spec.sku}: ${reserved} units reserved by live orders, on-hand set to ${reserved + spec.stock}`);
      }
    }

    created.push({ sku: spec.sku, id: productId, publish: spec.publish, stock: spec.stock, channels: spec.channels });
  }

  note(`${vendor.label}: ${created.length} products (${created.filter((p) => p.publish).length} published)`);
  return created;
}

/* -------------------------------------------------------------------------- */
/* Main                                                                       */
/* -------------------------------------------------------------------------- */

async function main() {
  console.log('Marketplace demo seed\n');

  // Before anything is requested or connected to. See the header.
  try {
    assertSeedTargetsAreLocal({ mongoUri: env.MONGODB_URI, apiBase: DEFAULT_BASE });
  } catch (error) {
    if (!(error instanceof NotLocalTargetError)) throw error;
    // The message only: it holds no address, and a stack trace adds nothing.
    console.error(error.message);
    process.exit(1);
  }

  if (!(await apiIsUp())) {
    console.error('The API is not answering on http://127.0.0.1:5000/health.');
    console.error('Start it first:  cd server && npm run dev');
    process.exit(1);
  }

  await connectDatabase();
  const summary = { accounts: {}, sellers: {}, products: {}, categories: {}, directWrites, notes };

  try {
    step('Accounts');
    await ensureAdminAccount();
    const admin = new Actor('admin');
    must(await admin.login(ACCOUNTS.admin.email, PASSWORD), 'admin login');
    note(`admin: ${ACCOUNTS.admin.email} signed in`);

    // Affiliate applications are accepted only while the programme is open.
    const settingsBefore = await admin.get('/admin/settings');
    const wasOpen = settingsBefore.body?.data?.settings?.limits?.affiliateRegistrationOpen === true;
    if (!wasOpen) {
      must(
        await admin.patch('/admin/settings', { limits: { affiliateRegistrationOpen: true } }),
        'open the affiliate programme for the seed',
      );
    }

    const actors = {};
    try {
      for (const key of Object.keys(ACCOUNTS)) {
        if (key === 'admin') continue;
        actors[key] = await ensureAccount(key);
      }
    } finally {
      if (!wasOpen) {
        await admin.patch('/admin/settings', { limits: { affiliateRegistrationOpen: false } });
      }
    }
    actors.admin = admin;

    step('Categories');
    const categoryIds = await ensureCategories(admin);
    summary.categories = categoryIds;

    step('Seller onboarding');
    summary.sellers.vendorA = await onboardVendor(actors.vendorA, admin, {
      businessName: 'Audit Vendor A Industries',
      outcome: 'APPROVE',
    });
    summary.sellers.vendorB = await onboardVendor(actors.vendorB, admin, {
      businessName: 'Audit Vendor B Traders',
      outcome: 'APPROVE',
    });
    summary.sellers.vendorPending = await onboardVendor(actors.vendorPending, admin, {
      businessName: 'Audit Vendor Pending Co',
      outcome: 'PROFILE_ONLY',
    });
    summary.sellers.vendorRejected = await onboardVendor(actors.vendorRejected, admin, {
      businessName: 'Audit Vendor Rejected Co',
      outcome: 'REJECT',
    });
    summary.sellers.vendorSuspended = await onboardVendor(actors.vendorSuspended, admin, {
      businessName: 'Audit Vendor Suspended Co',
      outcome: 'APPROVE',
    });

    const suspend = await admin.post(
      `/admin/sellers/${summary.sellers.vendorSuspended.sellerId}/suspension`,
      { suspended: true, reason: 'Audit seed suspension' },
    );
    note(`vendorSuspended suspension → HTTP ${suspend.status}`);
    summary.sellers.vendorSuspended.suspendStatus = suspend.status;

    step('Products and inventory');
    summary.products.vendorA = await ensureProducts(actors.vendorA, admin, categoryIds, PRODUCTS_A);
    summary.products.vendorB = await ensureProducts(actors.vendorB, admin, categoryIds, PRODUCTS_B);

    step('Customer address book');
    for (const key of ['customer', 'customer2', 'b2bBuyer']) {
      const list = must(await actors[key].get('/customer/addresses'), `list addresses ${key}`);
      const rows = Array.isArray(list) ? list : (list.addresses ?? list.items ?? []);
      if (rows.length === 0) {
        must(
          await actors[key].post('/customer/addresses', {
            type: 'HOME',
            label: 'Audit seed',
            recipientName: `${ACCOUNTS[key].firstName} ${ACCOUNTS[key].lastName}`,
            recipientPhone: '+91 98400 11111',
            line1: '4 Anna Salai',
            city: 'Chennai',
            state: 'Tamil Nadu',
            country: 'India',
            pincode: '600002',
            isDefault: true,
          }),
          `create address ${key}`,
        );
      }
      note(`${key}: address book ready`);
    }

    step('Affiliates');
    for (const key of ['affiliate', 'affiliate2']) {
      // Same shape as /vendor/me: 200 with `{ affiliate: null }` means "no".
      // The application was made at signup; an account that predates that
      // has none, and no other way to make one exists.
      const mine = await actors[key].get('/affiliate/me');
      if (!mine.ok || !mine.body?.data?.affiliate) {
        note(`${key}: no affiliate application (account existed before signup-time applications); skipped`);
        continue;
      }
      // A new application lands PENDING; only an admin ACTIVATE makes it
      // earn. `affiliate` is left ACTIVE and `affiliate2` PENDING on purpose,
      // so the audit has both a live and an unapproved affiliate.
      let pending = (await actors[key].get('/affiliate/me')).body?.data?.affiliate;
      if (key === 'affiliate' && pending && pending.status === 'PENDING') {
        const review = await admin.post(`/admin/affiliates/${pending.id}/review`, {
          decision: 'ACTIVATE',
          reason: 'Audit seed activation',
        });
        note(`affiliate activation → HTTP ${review.status}`);
      }

      const profile = await actors[key].get('/affiliate/me');
      const data = profile.body?.data?.affiliate ?? profile.body?.data;
      summary.accounts[key] = { email: ACCOUNTS[key].email, referralCode: data?.referralCode ?? null, status: data?.status ?? null };
      note(`${key}: code=${data?.referralCode ?? 'n/a'} status=${data?.status ?? 'n/a'}`);
    }

    /* ---------------------------------------------------------------- */

    step('Sponsored placement inventory');

    /**
     * ONE SPACE, AND THE AUCTIONS THAT FOLLOW FROM IT.
     *
     * Both through the real admin endpoints: the space is created exactly as an
     * administrator creates one, and the auctions come from the SAME
     * housekeeping pass the cron runs — generate, then open. Nothing here
     * writes a model directly and nothing invents an auction, so what the
     * vendor screens read is what the product would really produce.
     *
     * `generateUpcoming` sets `bidsOpenAt: now`, so the opening pass in the
     * same run puts the generated months straight into OPEN. A month whose
     * bidding window has already closed — the nearest one, in the last days
     * before it starts — correctly stays SCHEDULED and is not opened.
     */
    const existingSpaces = await admin.get('/admin/sponsored-spaces', { query: { limit: 50 } });
    const already = (existingSpaces.body?.data ?? []).find((space) => space.key === 'HOME_HERO');

    const space =
      already ??
      must(
        await admin.post('/admin/sponsored-spaces', {
          key: 'HOME_HERO',
          name: 'Home hero banner',
          placement: 'HOME',
          slotCount: 1,
          reservePrice: 100000,
          description: 'The banner across the top of the home page.',
        }),
        'create sponsored space',
      )?.space;

    note(`sponsored space: ${space?.key ?? 'n/a'} (${space?.id ?? 'n/a'})`);

    const housekeeping = await admin.post('/admin/ad-auctions/housekeeping', {});
    note(`auction housekeeping → HTTP ${housekeeping.status}`);

    const auctions = await admin.get('/admin/ad-auctions', { query: { limit: 50 } });
    const open = (auctions.body?.data ?? []).filter((auction) => auction.status === 'OPEN');
    summary.sponsoredSpaces = {
      key: space?.key ?? null,
      auctions: (auctions.body?.data ?? []).length,
      open: open.length,
    };
    note(`auctions: ${(auctions.body?.data ?? []).length} total, ${open.length} open for bidding`);

    /* ---------------------------------------------------------------- */

    for (const key of Object.keys(ACCOUNTS)) {
      summary.accounts[key] = { ...(summary.accounts[key] ?? {}), email: ACCOUNTS[key].email, password: PASSWORD };
    }

    /* ---------------------------------------------------------------- */

    step('Summary');
    console.table(
      Object.entries(summary.accounts).map(([key, value]) => ({
        account: key,
        email: value.email,
        password: PASSWORD,
        extra: value.referralCode ? `referral=${value.referralCode}` : '',
      })),
    );

    console.log('\nSellers');
    console.table(
      Object.entries(summary.sellers).map(([key, value]) => ({
        vendor: key,
        sellerId: String(value.sellerId),
        status: value.status,
      })),
    );

    console.log(`\nProducts: vendorA=${summary.products.vendorA.length}, vendorB=${summary.products.vendorB.length}`);

    if (directWrites.length) {
      console.log('\nDIRECT MODEL WRITES (no legitimate API path):');
      for (const w of directWrites) console.log(`  - ${w.what}\n      why: ${w.why}`);
    } else {
      console.log('\nDIRECT MODEL WRITES: none');
    }

    writeFileSync(
      new URL('./audit/seed-summary.json', import.meta.url),
      JSON.stringify({ summary, evidenceCount: evidence.length }, null, 2),
    );
    writeFileSync(
      new URL('./audit/seed-evidence.json', import.meta.url),
      JSON.stringify(evidence, null, 2),
    );
    console.log('\nWrote scripts/audit/seed-summary.json and scripts/audit/seed-evidence.json');
  } finally {
    await disconnectDatabase();
    await mongoose.disconnect().catch(() => {});
  }
}

/**
 * Only when this file IS the program.
 *
 * `ACCOUNTS` is exported so a test can assert the fixture — that no demo
 * account asks public registration for a role no visitor may claim — without
 * seeding anything. An unguarded `main()` would connect to a database the
 * moment such a test imported the module.
 */
if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  main().catch((error) => {
    console.error(`\nSeed failed: ${error.message}`);
    console.error(error.stack);
    process.exitCode = 1;
    disconnectDatabase().finally(() => process.exit(1));
  });
}
