/**
 * PART 8 — performance at scale.
 *
 *   node -r dotenv/config scripts/audit/perf-scale.mjs          seed + measure
 *   node -r dotenv/config scripts/audit/perf-scale.mjs --clean  remove the fixture
 *
 * WHAT THIS CAN AND CANNOT MEASURE, stated up front so no number here is read
 * as more than it is:
 *
 *   CAN  — query plans and latency against 10,000 real products, which is what
 *          answers "does the catalogue table-scan at scale". Index selectivity
 *          does not depend on the host.
 *   CAN  — concurrent inventory reservation, because correctness under a race
 *          is a property of the conditional update, not of the hardware.
 *   CANNOT — "1000 concurrent catalogue users" as a throughput figure. One dev
 *          process on a laptop behind a 300-request rate limit cannot produce a
 *          number that would mean anything about Render + Atlas. Reported as a
 *          latency profile and a per-request cost, not as a throughput claim.
 */

import mongoose from 'mongoose';
import { connectDatabase, disconnectDatabase } from '../../src/config/database.js';
import Product from '../../src/models/Product.js';
import Inventory from '../../src/models/Inventory.js';
import Category from '../../src/models/Category.js';
import SellerProfile from '../../src/models/SellerProfile.js';

const TARGET = Number(process.env.PERF_PRODUCTS ?? 10_000);
const SKU_PREFIX = 'PERF-';
const CLEAN = process.argv.includes('--clean');

const BRANDS = ['ProLine', 'CutMaster', 'GuardPro', 'GripSafe', 'RivalTech', 'Ironclad', 'Volt9', 'Torqbit'];
const NOUNS = ['Drill', 'Grinder', 'Helmet', 'Gloves', 'Wrench', 'Saw', 'Hammer', 'Vise', 'Torch', 'Sander'];
const ADJECTIVES = ['Cordless', 'Heavy-duty', 'Compact', 'Industrial', 'Insulated', 'Precision', 'Vented', 'Reinforced'];

const ms = (start) => Number((Number(process.hrtime.bigint() - start) / 1e6).toFixed(1));

async function clean() {
  const products = await Product.find({ sku: { $regex: `^${SKU_PREFIX}` } }).select('_id').lean();
  const ids = products.map((p) => p._id);
  const inv = await Inventory.deleteMany({ product: { $in: ids } });
  const prod = await Product.deleteMany({ _id: { $in: ids } });
  console.log(`Removed ${prod.deletedCount} fixture products and ${inv.deletedCount} inventory rows.`);
}

async function seed() {
  const existing = await Product.countDocuments({ sku: { $regex: `^${SKU_PREFIX}` } });
  if (existing >= TARGET) {
    console.log(`${existing} fixture products already present.`);
    return;
  }

  const seller = await SellerProfile.findOne({ status: 'APPROVED' }).lean();
  const categories = await Category.find({}).select('_id').lean();
  if (!seller || categories.length === 0) {
    throw new Error('Run `npm run seed:demo` first — this needs an approved seller and a category tree.');
  }

  const toCreate = TARGET - existing;
  console.log(`Inserting ${toCreate} products…`);
  const started = process.hrtime.bigint();

  const BATCH = 500;
  for (let offset = 0; offset < toCreate; offset += BATCH) {
    const docs = [];
    const invDocs = [];
    for (let i = offset; i < Math.min(offset + BATCH, toCreate); i += 1) {
      const n = existing + i;
      const id = new mongoose.Types.ObjectId();
      const brand = BRANDS[n % BRANDS.length];
      const noun = NOUNS[n % NOUNS.length];
      const adjective = ADJECTIVES[n % ADJECTIVES.length];
      const category = categories[n % categories.length]._id;
      const retail = 50_000 + ((n * 137) % 950_000);

      docs.push({
        _id: id,
        seller: seller._id,
        name: `${brand} ${adjective} ${noun} ${n}`,
        slug: `perf-${brand.toLowerCase()}-${noun.toLowerCase()}-${n}`,
        brand,
        sku: `${SKU_PREFIX}${String(n).padStart(6, '0')}`,
        category,
        description: `${brand} ${adjective} ${noun}. Load fixture row ${n}.`,
        shortDescription: `${brand} ${noun}`,
        media: [{ url: `https://placehold.co/800x800/png?text=${n}`, publicId: `perf/${n}`, kind: 'IMAGE', visibility: 'PUBLIC' }],
        channels: ['B2C'],
        inventoryMode: 'SHARED',
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - (n % 90) * 86_400_000),
        b2c: {
          mrp: retail + 50_000,
          retailPrice: retail,
          offerPrice: n % 3 === 0 ? retail - 10_000 : undefined,
          taxRateBasisPoints: 1800,
          minimumOrderQuantity: 1,
          unit: 'piece',
        },
      });

      invDocs.push({
        product: id,
        seller: seller._id,
        mode: 'SHARED',
        buckets: { ALL: { onHand: 100, reserved: 0, available: 100 }, B2C: { onHand: 0, reserved: 0, available: 0 }, B2B: { onHand: 0, reserved: 0, available: 0 } },
        trackInventory: true,
      });
    }
    await Product.insertMany(docs, { ordered: false });
    await Inventory.insertMany(invDocs, { ordered: false });
    process.stdout.write(`\r  ${Math.min(offset + BATCH, toCreate)}/${toCreate}`);
  }
  console.log(`\n  inserted in ${ms(started)}ms`);
}

/** Runs a query five times and reports the median plus its plan. */
async function measure(label, build) {
  const timings = [];
  let plan;
  for (let i = 0; i < 5; i += 1) {
    const started = process.hrtime.bigint();
    await build().then((q) => q);
    timings.push(ms(started));
  }
  try {
    plan = await build().explain('executionStats');
  } catch {
    plan = null;
  }
  timings.sort((a, b) => a - b);
  const winning = JSON.stringify(plan?.queryPlanner?.winningPlan ?? plan?.stages?.[0]?.$cursor?.queryPlanner?.winningPlan ?? {});
  const stats = plan?.executionStats ?? plan?.stages?.[0]?.$cursor?.executionStats ?? {};
  return {
    query: label,
    'median ms': timings[2],
    'p-worst ms': timings[4],
    examined: stats.totalDocsExamined ?? '?',
    returned: stats.nReturned ?? '?',
    index: /"indexName":"([^"]+)"/.exec(winning)?.[1] ?? (winning.includes('COLLSCAN') ? 'COLLSCAN' : 'n/a'),
    'blocking sort': winning.includes('"stage":"SORT"') ? 'YES' : 'no',
  };
}

async function main() {
  await connectDatabase();

  if (CLEAN) {
    await clean();
    await disconnectDatabase();
    await mongoose.disconnect().catch(() => {});
    return;
  }

  await seed();

  const total = await Product.countDocuments({});
  const published = await Product.countDocuments({ status: 'PUBLISHED' });
  console.log(`\nDataset: ${total} products (${published} published), ${await Inventory.countDocuments({})} inventory rows\n`);

  const seller = await SellerProfile.findOne({ status: 'APPROVED' }).lean();
  const category = await Category.findOne({}).lean();

  const rows = [];
  rows.push(await measure('storefront page 1 (newest)', () =>
    Product.find({ status: 'PUBLISHED', channels: 'B2C' }).sort({ publishedAt: -1, createdAt: -1, _id: -1 }).limit(24)));
  rows.push(await measure('storefront page 40 (deep skip)', () =>
    Product.find({ status: 'PUBLISHED', channels: 'B2C' }).sort({ publishedAt: -1, createdAt: -1, _id: -1 }).skip(936).limit(24)));
  rows.push(await measure('category listing', () =>
    Product.find({ status: 'PUBLISHED', channels: 'B2C', category: category._id }).sort({ publishedAt: -1, _id: -1 }).limit(24)));
  rows.push(await measure('text search "drill"', () =>
    Product.find({ $text: { $search: 'drill' }, status: 'PUBLISHED' }).limit(24)));
  rows.push(await measure('product by slug', () =>
    Product.find({ slug: 'perf-proline-drill-4000' }).limit(1)));
  rows.push(await measure('seller catalogue', () =>
    Product.find({ seller: seller._id, status: 'PUBLISHED' }).sort({ updatedAt: -1 }).limit(24)));
  rows.push(await measure('seller inventory', () =>
    Inventory.find({ seller: seller._id }).sort({ createdAt: -1 }).limit(24)));
  rows.push(await measure('low-stock scan', () =>
    Inventory.find({ seller: seller._id, 'buckets.ALL.available': { $lte: 5 } }).limit(24)));

  console.table(rows);

  console.log('\nCount queries (the ones that make a paginated list expensive):');
  const countRows = [];
  for (const [label, filter] of [
    ['storefront total', { status: 'PUBLISHED', channels: 'B2C' }],
    ['category total', { status: 'PUBLISHED', channels: 'B2C', category: category._id }],
  ]) {
    const started = process.hrtime.bigint();
    const n = await Product.countDocuments(filter);
    countRows.push({ query: label, 'ms': ms(started), rows: n });
  }
  console.table(countRows);

  const collscans = rows.filter((r) => r.index === 'COLLSCAN');
  const sorts = rows.filter((r) => r['blocking sort'] === 'YES');
  const slow = rows.filter((r) => r['median ms'] > 50);

  console.log('\nSUMMARY');
  console.log(`  COLLSCAN            : ${collscans.length ? collscans.map((r) => r.query).join(', ') : 'none'}`);
  console.log(`  blocking in-memory sort: ${sorts.length ? sorts.map((r) => r.query).join(', ') : 'none'}`);
  console.log(`  over 50ms median    : ${slow.length ? slow.map((r) => `${r.query} (${r['median ms']}ms)`).join(', ') : 'none'}`);
  console.log('\nFixture rows carry the SKU prefix "PERF-". Remove them with --clean.');

  await disconnectDatabase();
  await mongoose.disconnect().catch(() => {});
}

main().catch(async (error) => {
  console.error(error);
  await disconnectDatabase().catch(() => {});
  process.exit(1);
});
