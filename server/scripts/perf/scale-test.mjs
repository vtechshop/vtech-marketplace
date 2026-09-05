/**
 * Catalogue scalability test.
 *
 *   npm run perf:scale                 100,000 products (default)
 *   PERF_PRODUCTS=10000 npm run perf:scale
 *
 * WHY THIS EXISTS
 * ---------------
 * The storefront listing sorts inside `$facet`, and a `$sort` in a facet
 * sub-pipeline cannot use an index — the facet receives whatever the preceding
 * `$match` produced and orders it itself. Below MongoDB's 100MB per-stage limit
 * that is merely work; above it the request does not slow down, it fails with
 * `QueryExceededMemoryLimitNoDiskUseAllowed`. `search.service.js` enables
 * `allowDiskUse` on that one aggregation so the cliff becomes a gradient.
 *
 * This asserts the property at the size where it matters, against the REAL
 * service rather than a reconstruction of it.
 *
 * SELF-CONTAINED, DELIBERATELY. It boots its own in-memory replica set — the
 * same one the test suite uses — so it needs no Docker, no Atlas and no
 * credentials, and it produces the same answer on a laptop and on a CI runner.
 * It is not part of `npm test`: seeding 100k documents takes minutes, and a
 * gate that slow stops being run.
 */

import { MongoMemoryReplSet } from 'mongodb-memory-server';
import mongoose from 'mongoose';

/* Env before any application module loads — config/env.js freezes at import. */
process.env.NODE_ENV = 'test';
process.env.LOG_LEVEL = 'error';
process.env.JWT_ACCESS_SECRET = 'perf-access-secret-at-least-32-characters-long!!';
process.env.JWT_REFRESH_SECRET = 'perf-refresh-secret-at-least-32-characters-long!';
process.env.CORS_ORIGINS = 'http://localhost:5173';

const TARGET = Number(process.env.PERF_PRODUCTS ?? 100_000);
const BATCH = 2_000;

const BRANDS = ['ProLine', 'CutMaster', 'GuardPro', 'GripSafe', 'RivalTech', 'Ironclad', 'Volt9', 'Torqbit'];
const NOUNS = ['Drill', 'Grinder', 'Helmet', 'Gloves', 'Wrench', 'Saw', 'Hammer', 'Vise', 'Torch', 'Sander'];
const ADJECTIVES = ['Cordless', 'Heavy-duty', 'Compact', 'Industrial', 'Insulated', 'Precision'];

/** Realistic body text, so avgObjSize resembles a real catalogue row. */
const FILLER = 'Specification and handling notes for this line item. '.repeat(6);

const ms = (start) => Number((Number(process.hrtime.bigint() - start) / 1e6).toFixed(1));
const failures = [];

function check(name, pass, detail) {
  console.log(`  ${pass ? 'PASS ' : 'FAIL '} ${name}\n         ${detail}`);
  if (!pass) failures.push(name);
}

async function main() {
  console.log(`Catalogue scalability test — ${TARGET.toLocaleString()} products\n`);

  console.log('Booting an in-memory single-node replica set…');
  const replicaSet = await MongoMemoryReplSet.create({ replSet: { count: 1, storageEngine: 'wiredTiger' } });
  process.env.MONGODB_URI = replicaSet.getUri();
  process.env.MONGODB_DB_NAME = 'perf';

  const { default: Product } = await import('../../src/models/Product.js');
  const { default: Category } = await import('../../src/models/Category.js');
  const { default: SellerProfile } = await import('../../src/models/SellerProfile.js');
  const { default: User } = await import('../../src/models/User.js');
  const { default: searchService } = await import('../../src/services/search.service.js');

  await mongoose.connect(process.env.MONGODB_URI, { dbName: 'perf' });

  /* ---- fixtures ------------------------------------------------------- */
  const user = await User.create({
    firstName: 'Perf', lastName: 'Seller', email: `perf.${Date.now()}@example.test`,
    password: 'PerfPass123', roles: ['VENDOR'],
  });
  const seller = await SellerProfile.create({
    user: user._id, businessName: 'Perf Traders', slug: `perf-${Date.now()}`,
    sellerType: 'WHOLESALER', status: 'APPROVED', sellingChannels: ['B2C', 'B2B'],
  });
  const category = await Category.create({
    name: 'Perf Category', slug: 'perf-category', path: '/perf-category', depth: 0,
  });

  console.log('Building the declared indexes…');
  await Product.syncIndexes();

  /* ---- seed ----------------------------------------------------------- */
  console.log(`Inserting ${TARGET.toLocaleString()} products in batches of ${BATCH}…`);
  const seedStart = process.hrtime.bigint();
  for (let offset = 0; offset < TARGET; offset += BATCH) {
    const docs = [];
    for (let i = offset; i < Math.min(offset + BATCH, TARGET); i += 1) {
      const brand = BRANDS[i % BRANDS.length];
      const noun = NOUNS[i % NOUNS.length];
      const retail = 50_000 + ((i * 137) % 950_000);
      docs.push({
        seller: seller._id,
        name: `${brand} ${ADJECTIVES[i % ADJECTIVES.length]} ${noun} ${i}`,
        slug: `perf-${i}`,
        brand,
        sku: `PERF-${String(i).padStart(7, '0')}`,
        category: category._id,
        description: `${brand} ${noun}. ${FILLER}`,
        shortDescription: `${brand} ${noun}`,
        media: [{ url: `https://example.invalid/${i}.png`, publicId: `perf/${i}`, kind: 'IMAGE', visibility: 'PUBLIC' }],
        channels: ['B2C'],
        inventoryMode: 'SHARED',
        status: 'PUBLISHED',
        publishedAt: new Date(Date.now() - (i % 365) * 86_400_000),
        b2c: {
          mrp: retail + 50_000, retailPrice: retail,
          offerPrice: i % 3 === 0 ? retail - 10_000 : undefined,
          taxRateBasisPoints: 1800, minimumOrderQuantity: 1, unit: 'piece',
        },
      });
    }
    await Product.insertMany(docs, { ordered: false, lean: true });
    process.stdout.write(`\r  ${Math.min(offset + BATCH, TARGET).toLocaleString()} / ${TARGET.toLocaleString()}`);
  }
  console.log(`\r  seeded ${TARGET.toLocaleString()} in ${(ms(seedStart) / 1000).toFixed(1)}s          `);

  // `collection.stats()` was removed in driver 6; collStats is the command form.
  const [{ avgObjSize = 0, count = 0 } = {}] = await mongoose.connection.db
    .aggregate([{ $collStats: { storageStats: {} } }])
    .toArray()
    .then((rows) => rows.map((r) => ({ avgObjSize: r.storageStats?.avgObjSize, count: r.storageStats?.count })))
    .catch(() => [{}]);
  const measured = avgObjSize || (await Product.findOne().lean().then((d) => JSON.stringify(d).length));
  const sortableMB = ((measured * TARGET) / 1_048_576).toFixed(0);
  console.log(`  avgObjSize ~${measured} bytes · the facet sort handles ~${sortableMB} MB of documents\n`);

  /* ---- 1. no COLLSCAN on the hot paths -------------------------------- */
  console.log('Query plans');
  const plans = [
    ['storefront listing', () => Product.find({ status: 'PUBLISHED', channels: 'B2C' }).sort({ publishedAt: -1, createdAt: -1, _id: -1 }).limit(24)],
    ['category listing', () => Product.find({ status: 'PUBLISHED', channels: 'B2C', category: category._id }).limit(24)],
    ['product by slug', () => Product.find({ slug: 'perf-50000' }).limit(1)],
    ['seller catalogue', () => Product.find({ seller: seller._id, status: 'PUBLISHED' }).sort({ updatedAt: -1 }).limit(24)],
    ['text search', () => Product.find({ $text: { $search: 'drill' }, status: 'PUBLISHED' }).limit(24)],
  ];
  for (const [name, build] of plans) {
    const plan = await build().explain('executionStats');
    const winning = JSON.stringify(plan.queryPlanner.winningPlan);
    const index = /"indexName":"([^"]+)"/.exec(winning)?.[1] ?? 'COLLSCAN';
    const examined = plan.executionStats.totalDocsExamined;
    const returned = plan.executionStats.nReturned;
    check(
      `${name} uses an index`,
      !winning.includes('COLLSCAN'),
      `index=${index} · examined ${examined} for ${returned} returned · ${plan.executionStats.executionTimeMillis}ms`,
    );
  }

  /* ---- 2. the facet listing does not blow up -------------------------- */
  console.log('\nThe listing aggregation at scale');
  for (const sort of ['newest', 'price_asc', 'price_desc']) {
    const started = process.hrtime.bigint();
    let error = null;
    let result = null;
    try {
      result = await searchService.searchProducts({ sort, limit: 24, page: 1 });
    } catch (thrown) {
      error = thrown;
    }
    check(
      `sort=${sort} completes without a memory exception`,
      !error,
      error
        ? `${error.codeName ?? error.name}: ${error.message.slice(0, 120)}`
        : `${result.items.length} items of ${result.total.toLocaleString()} in ${ms(started)}ms`,
    );
  }

  /* deep pagination is where an unbounded sort hurts most */
  const deepStart = process.hrtime.bigint();
  let deepError = null;
  let deep = null;
  try {
    deep = await searchService.searchProducts({ sort: 'newest', limit: 24, page: Math.floor(TARGET / 24 / 2) });
  } catch (thrown) {
    deepError = thrown;
  }
  check(
    'deep pagination completes without a memory exception',
    !deepError,
    deepError
      ? `${deepError.codeName ?? deepError.name}: ${deepError.message.slice(0, 120)}`
      : `page ${Math.floor(TARGET / 24 / 2)} returned ${deep.items.length} items in ${ms(deepStart)}ms`,
  );

  /* ---- 3. the option that makes it safe is actually set --------------- */
  const captured = [];
  const original = Product.aggregate.bind(Product);
  Product.aggregate = (...args) => {
    const aggregate = original(...args);
    captured.push(aggregate);
    return aggregate;
  };
  await searchService.searchProducts({ limit: 5 });
  Product.aggregate = original;
  check(
    'the listing aggregation permits a disk spill',
    captured.at(-1)?.options?.allowDiskUse === true,
    `allowDiskUse=${captured.at(-1)?.options?.allowDiskUse}`,
  );

  /* ---- 4. the boundaries still hold at scale -------------------------- */
  console.log('\nBoundaries at scale');
  const page = await searchService.searchProducts({ limit: 24 });
  check('no B2B configuration leaks into a retail listing', page.items.every((i) => i.b2b === null), `${page.items.length} items, every b2b === null`);
  check('the reported total matches the catalogue', page.total === TARGET, `total=${page.total.toLocaleString()} expected=${TARGET.toLocaleString()}`);

  /* ---- done ------------------------------------------------------------ */
  console.log(`\n${failures.length === 0 ? 'All checks passed.' : `${failures.length} FAILED: ${failures.join(', ')}`}`);

  await mongoose.disconnect();
  await replicaSet.stop();
  process.exit(failures.length === 0 ? 0 : 1);
}

main().catch(async (error) => {
  console.error('\nScale test crashed:', error);
  process.exit(1);
});
