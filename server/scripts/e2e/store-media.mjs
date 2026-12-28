/**
 * A store logo for the browser suite, written straight to its database.
 *
 *   node scripts/e2e/store-media.mjs <mongoUri> '<command json>'
 *   -> DONE <result json>
 *
 *   { "action": "logo", "email": "<seller's sign-in email>" }
 *     Gives that seller's store a logo, unless it already has one. The store
 *     must exist (the seller has opened Store settings). Returns `{ slug, set }`.
 *   { "action": "clear", "email": "..." }
 *     Removes a logo this script set (and only such a logo). Returns `{ removed }`.
 *
 * WHY NOT THROUGH THE API
 * -----------------------
 * The suite's API has no media storage, so a logo upload stops at 503 (the
 * upload itself is covered by server/tests/integration/stores.api.test.js).
 * Since SaaS S6a a store needs a logo before it can open, so the specs that
 * open a store put one in place as a successful upload would leave it.
 * Everything after (the readiness checks, publishing, the pages) is the real
 * thing. Logos made here carry the `e2e/` publicId prefix, which no upload
 * ever has, and only those are ever removed.
 *
 * No model that loads the server's configuration is imported (User does), so
 * neither `server/.env` nor its required settings are needed: the seller is
 * found in the users collection directly. CI has no `.env`, so this matters.
 */

import mongoose from 'mongoose';
import SellerProfile from '../../src/models/SellerProfile.js';
import Store from '../../src/models/Store.js';

const PREFIX = 'e2e/store-logo/';

const [uri, raw] = process.argv.slice(2);
if (!uri || !raw) {
  process.stderr.write('usage: store-media.mjs <mongoUri> <command json>\n');
  process.exit(2);
}
const command = JSON.parse(raw);

function artwork(label) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="128" height="128" viewBox="0 0 128 128">` +
    `<rect width="100%" height="100%" rx="16" fill="#0f766e"/>` +
    `<text x="50%" y="50%" fill="#ffffff" font-family="sans-serif" font-size="56" ` +
    `text-anchor="middle" dominant-baseline="central">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

async function storeFor(email) {
  const user = await mongoose.connection
    .collection('users')
    .findOne({ email: String(email).toLowerCase() }, { projection: { _id: 1 } });
  if (!user) throw new Error(`no user ${email}`);
  const seller = await SellerProfile.findOne({ user: user._id }).select('_id').lean();
  if (!seller) throw new Error(`no seller profile for ${email}`);
  const store = await Store.findOne({ seller: seller._id });
  if (!store) throw new Error(`no store yet for ${email}: open Store settings first`);
  return store;
}

async function logo(email) {
  const store = await storeFor(email);
  if (store.branding?.logo?.url) return { slug: store.slug, set: false };
  store.branding.logo = { publicId: `${PREFIX}${store._id}`, url: artwork('S'), alt: null };
  await store.save();
  return { slug: store.slug, set: true };
}

async function clear(email) {
  const store = await storeFor(email);
  if (!store.branding?.logo?.publicId?.startsWith(PREFIX)) return { removed: false };
  store.branding.logo = null;
  await store.save();
  return { removed: true };
}

await mongoose.connect(uri, { dbName: process.env.MONGODB_DB_NAME || 'e2e' });
try {
  const actions = { logo, clear };
  const run = actions[command.action];
  if (!run) throw new Error(`unknown action ${command.action}`);
  process.stdout.write(`DONE ${JSON.stringify(await run(command.email))}\n`);
} finally {
  await mongoose.disconnect();
}
