/**
 * Home banners for the browser suite, written straight to its database.
 *
 *   node scripts/e2e/storefront-banners.mjs <mongoUri> '<command json>'
 *   -> DONE <result json>
 *
 *   { "action": "replace", "banners": [ { name, altText, width, height,
 *       productId? | productSku?, channel? (B2C | B2B, default B2C), isActive?,
 *       position?, startAt?, endAt? } ] }
 *     Removes every banner this script made before, then saves these, through
 *     the StorefrontBanner model. Returns `{ banners: [{ id, name, productId }] }`.
 *   { "action": "clear" }
 *     Removes every banner this script made. Returns `{ removed }`.
 *
 * WHY NOT THROUGH THE API
 * -----------------------
 * The suite's API has no media storage, so an upload that passes every check
 * stops at 503 (spec 07 relies on exactly that). A banner IS its uploaded
 * image, so the admin endpoint cannot make one here. This puts the record in
 * place as a successful upload would leave it; everything after — the public
 * list, its ordering, its schedule and product-visibility rules, the pages —
 * is the real thing. Like `mongo-daemon.mjs`, it keeps the client from knowing
 * how the backend stores anything.
 *
 * The artwork is an inline SVG of the requested size, so a page can be checked
 * for drawing it whole. Banners made here carry the `e2e/` publicId prefix,
 * which no upload ever has, and only those are ever removed.
 */

import mongoose from 'mongoose';
import StorefrontBanner from '../../src/models/StorefrontBanner.js';
import Product from '../../src/models/Product.js';

const PREFIX = 'e2e/storefront-banner/';

const [uri, raw] = process.argv.slice(2);
if (!uri || !raw) {
  process.stderr.write('usage: storefront-banners.mjs <mongoUri> <command json>\n');
  process.exit(2);
}
const command = JSON.parse(raw);

function artwork({ width, height, label }) {
  const svg =
    `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}">` +
    `<rect width="100%" height="100%" fill="#1d4ed8"/>` +
    `<text x="50%" y="50%" fill="#ffffff" font-family="sans-serif" font-size="${Math.round(height / 5)}" ` +
    `text-anchor="middle" dominant-baseline="middle">${label}</text></svg>`;
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svg)}`;
}

async function clear() {
  const { deletedCount } = await StorefrontBanner.deleteMany({ 'image.publicId': { $regex: `^${PREFIX}` } });
  return { removed: deletedCount };
}

async function replace(banners = []) {
  await clear();
  const saved = [];
  for (const [index, banner] of banners.entries()) {
    let product = banner.productId ? new mongoose.Types.ObjectId(banner.productId) : null;
    if (banner.productSku) {
      const found = await Product.findOne({ sku: banner.productSku }).select('_id').lean();
      if (!found) throw new Error(`no product with SKU ${banner.productSku}`);
      product = found._id;
    }
    const doc = await StorefrontBanner.create({
      name: banner.name,
      altText: banner.altText,
      image: {
        url: artwork({ width: banner.width, height: banner.height, label: banner.name }),
        publicId: `${PREFIX}${index}-${Date.now()}`,
        width: banner.width,
        height: banner.height,
        format: 'svg',
        bytes: 1,
      },
      product,
      channel: banner.channel ?? 'B2C',
      isActive: banner.isActive ?? true,
      position: banner.position ?? index,
      startAt: banner.startAt ?? null,
      endAt: banner.endAt ?? null,
    });
    saved.push({ id: String(doc._id), name: doc.name, channel: doc.channel, productId: product ? String(product) : null });
  }
  return { banners: saved };
}

await mongoose.connect(uri, { dbName: process.env.MONGODB_DB_NAME || 'e2e' });
try {
  const result =
    command.action === 'replace'
      ? await replace(command.banners)
      : command.action === 'clear'
        ? await clear()
        : (() => {
            throw new Error(`unknown action ${command.action}`);
          })();
  process.stdout.write(`DONE ${JSON.stringify(result)}\n`);
} finally {
  await mongoose.disconnect();
}
