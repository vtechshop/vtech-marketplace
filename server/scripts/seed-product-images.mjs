/**
 * ==========================================================================
 *  DEMO PRODUCT IMAGERY
 * ==========================================================================
 *
 * Writes one SVG per product category into `client/public/products/`, and
 * points the seeded catalogue at them.
 *
 * ---------------------------------------------------------------------------
 * WHY DRAWN RATHER THAN PHOTOGRAPHED
 * ---------------------------------------------------------------------------
 * A stock-photo CDN would look better, and it was the first thing tried. It is
 * rejected for a reason worth writing down: a URL can be verified to return
 * `200 image/jpeg`, and NOT to depict the product it is attached to. Pointing a
 * cordless drill at a photo id nobody has looked at is how a demo ends up
 * showing a beach — or worse — under "GuardPro Safety Helmet".
 *
 * These are drawn from the product's own category, so what the card shows is
 * always what the card is about.
 *
 * Two smaller reasons, both real:
 *
 *   - they are SERVED BY THE APP. `placehold.co` is a third party: an ad
 *     blocker, an offline laptop or a corporate proxy turns every product image
 *     into a broken icon, and `ProductCard`/`ProductDetail` have no `onError`
 *     fallback — their placeholder only covers "no media recorded".
 *   - an SVG is about 1 KB and scales to any card size without a second
 *     request or a layout shift.
 *
 * ---------------------------------------------------------------------------
 * SCOPE
 * ---------------------------------------------------------------------------
 * DEMO DATA ONLY. Real product imagery is uploaded by sellers through
 * `POST /vendor/products/:id/media`, which streams to Cloudinary. Nothing here
 * touches that path, the Product model, or any service.
 *
 * Run:  node scripts/seed-product-images.mjs
 *       node scripts/seed-product-images.mjs --write-db   (also update rows)
 */

import { mkdirSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, resolve, join } from 'node:path';

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC_DIR = resolve(HERE, '../../client/public/products');

/** Where the browser fetches them from. Same origin — see the header. */
export const IMAGE_BASE = '/products';

/**
 * The palette, borrowed from the storefront rather than invented, so a card
 * does not look like it came from somewhere else.
 */
const INK = '#1d2433';
const MUTED = '#6b7488';
const LINE = '#c9cfdb';

/**
 * One drawing per category.
 *
 * Line art, not illustration: a single stroke colour reads at 200px on a card
 * and at 800px on the detail page without redrawing, and it does not compete
 * with the price for attention.
 */
const ICONS = {
  drill: `
    <path d="M60 108h58a10 10 0 0 1 10 10v20a10 10 0 0 1-10 10H60z"/>
    <path d="M128 122h34v12h-34z"/>
    <path d="M162 124h26l14 4-14 4h-26z"/>
    <path d="M74 148v34a10 10 0 0 0 10 10h16a10 10 0 0 0 10-10v-14"/>
    <path d="M60 108V96a8 8 0 0 1 8-8h24"/>
    <circle cx="96" cy="128" r="9"/>`,
  grinder: `
    <path d="M52 116h74a8 8 0 0 1 8 8v16a8 8 0 0 1-8 8H52z"/>
    <path d="M134 118h20v28h-20z"/>
    <circle cx="176" cy="132" r="30"/>
    <circle cx="176" cy="132" r="9"/>
    <path d="M52 122v-8a8 8 0 0 1 8-8h20"/>
    <path d="M70 152v10"/>`,
  helmet: `
    <path d="M56 148a72 72 0 0 1 144 0"/>
    <path d="M44 148h168a8 8 0 0 1 8 8v6a8 8 0 0 1-8 8H44a8 8 0 0 1-8-8v-6a8 8 0 0 1 8-8z"/>
    <path d="M110 78h36v18h-36z"/>
    <path d="M100 148V96"/>
    <path d="M156 148V96"/>`,
  gloves: `
    <path d="M92 76a12 12 0 0 1 24 0v58"/>
    <path d="M116 88a12 12 0 0 1 24 0v46"/>
    <path d="M140 100a12 12 0 0 1 24 0v34"/>
    <path d="M164 116a12 12 0 0 1 22 6v44a54 54 0 0 1-54 54h-20a48 48 0 0 1-48-48v-38a12 12 0 0 1 22-6"/>
    <path d="M86 128v26"/>`,
  wrench: `
    <path d="M170 62a40 40 0 0 0-46 54L66 174a16 16 0 0 0 22 22l58-58a40 40 0 0 0 54-46l-26 26-24-6-6-24z"/>
    <circle cx="80" cy="182" r="6"/>`,
  visor: `
    <path d="M52 120a76 76 0 0 1 152 0v22a12 12 0 0 1-12 12H64a12 12 0 0 1-12-12z"/>
    <path d="M64 154v18a24 24 0 0 0 24 24h80a24 24 0 0 0 24-24v-18"/>
    <path d="M96 96a44 44 0 0 1 64 0"/>`,
};

/** SKU fragment -> the drawing that belongs to it. */
const CATEGORY_BY_SKU = [
  [/DRILL/i, 'drill'],
  [/GRIND/i, 'grinder'],
  [/HELM/i, 'helmet'],
  [/GLOVE/i, 'gloves'],
  [/WRENCH|DRAFT-01/i, 'wrench'],
  [/VISOR|DRAFT-02/i, 'visor'],
];

export function categoryFor(sku = '') {
  return CATEGORY_BY_SKU.find(([pattern]) => pattern.test(sku))?.[1] ?? 'drill';
}

/** XML-safe. A product name may legitimately contain `&`, and one unescaped
 *  ampersand makes the whole file unparseable — a blank card, not a broken one. */
const xml = (value) =>
  String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');

/** Break a name onto at most two lines without cutting a word in half. */
function wrap(name, max = 22) {
  const words = String(name).split(/\s+/);
  const lines = [''];

  for (const word of words) {
    const line = lines.at(-1);
    if (!line) lines[lines.length - 1] = word;
    else if (`${line} ${word}`.length <= max) lines[lines.length - 1] = `${line} ${word}`;
    else lines.push(word);
  }

  if (lines.length <= 2) return lines;
  return [lines[0], `${lines.slice(1).join(' ').slice(0, max - 1)}…`];
}

export function buildSvg({ sku, name, brand }) {
  const icon = ICONS[categoryFor(sku)];
  const lines = wrap(name);
  const titleY = lines.length === 1 ? 636 : 616;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 800 800" width="800" height="800" role="img" aria-label="${xml(name)}">
  <defs>
    <linearGradient id="bg" x1="0" y1="0" x2="0" y2="1">
      <stop offset="0" stop-color="#ffffff"/>
      <stop offset="1" stop-color="#eef1f6"/>
    </linearGradient>
  </defs>
  <rect width="800" height="800" fill="url(#bg)"/>
  <g transform="translate(272 208) scale(1.02)" fill="none" stroke="${LINE}" stroke-width="9"
     stroke-linecap="round" stroke-linejoin="round">${icon}
  </g>
  <text x="400" y="560" text-anchor="middle" font-family="Segoe UI, Roboto, Helvetica, Arial, sans-serif"
        font-size="26" letter-spacing="3" fill="${MUTED}">${xml(String(brand ?? '').toUpperCase())}</text>
${lines
  .map(
    (line, index) =>
      `  <text x="400" y="${titleY + index * 44}" text-anchor="middle" font-family="Segoe UI, Roboto, Helvetica, Arial, sans-serif" font-size="38" font-weight="600" fill="${INK}">${xml(line)}</text>`,
  )
  .join('\n')}
  <text x="400" y="${titleY + lines.length * 44 + 26}" text-anchor="middle" font-family="ui-monospace, SFMono-Regular, Menlo, monospace"
        font-size="22" fill="${MUTED}">${xml(sku)}</text>
</svg>
`;
}

/* ========================================================================== *
 * Runner
 * ========================================================================== */

const writeDb = process.argv.includes('--write-db');

const mongoose = writeDb ? (await import('mongoose')).default : null;

mkdirSync(PUBLIC_DIR, { recursive: true });

let products;

if (writeDb) {
  const env = (await import('../src/config/env.js')).default;
  await mongoose.connect(env.MONGODB_URI, { dbName: env.MONGODB_DB_NAME });
  products = await mongoose.connection
    .collection('products')
    .find({}, { projection: { sku: 1, name: 1, brand: 1, media: 1 } })
    .toArray();
} else {
  // Without the database, draw one card per category so the files exist.
  products = Object.keys(ICONS).map((category) => ({
    sku: `SAMPLE-${category.toUpperCase()}`,
    name: category,
    brand: 'Sample',
  }));
}

let written = 0;
let updated = 0;

for (const product of products) {
  const file = `${String(product.sku).toLowerCase()}.svg`;
  writeFileSync(join(PUBLIC_DIR, file), buildSvg(product), 'utf8');
  written += 1;

  if (!writeDb) continue;

  const url = `${IMAGE_BASE}/${file}`;

  /**
   * `$set` on an existing asset, `$push` when there is none — the two draft
   * products have no media at all, and a `$set` on `media.0.url` would silently
   * do nothing for them.
   */
  const hasMedia = Array.isArray(product.media) && product.media.length > 0;

  await mongoose.connection.collection('products').updateOne(
    { _id: product._id },
    hasMedia
      ? { $set: { 'media.0.url': url, 'media.0.alt': product.name } }
      : {
          $push: {
            media: {
              url,
              publicId: `demo-seed/products/${product.sku}`,
              kind: 'IMAGE',
              alt: product.name,
              position: 0,
              visibility: 'PUBLIC',
            },
          },
        },
  );

  updated += 1;
  process.stdout.write(`  ${String(product.sku).padEnd(18)} ${url}\n`);
}

process.stdout.write(`\n${written} image(s) written to client/public/products\n`);
if (writeDb) {
  process.stdout.write(`${updated} product row(s) pointed at them\n`);
  await mongoose.disconnect();
}
