import { describe, it, expect, vi } from 'vitest';
import mongoose from 'mongoose';
import SpacePayment from '../../src/models/SpacePayment.js';
import { PAYMENT_TXN_STATUS } from '../../src/constants/status.js';
import * as migration from '../../migrations/023-space-payment-provider-id-index.js';

/**
 * ==========================================================================
 *  SPONSORED PLACEMENT PAYMENTS — one attempt per REAL gateway id
 * ==========================================================================
 *
 * `providerPaymentId` is null until the gateway issues an id, and stays null
 * for an attempt the gateway could not be reached for. The unique index on it
 * was `sparse`, which skips a document that LACKS the field — not one that
 * holds null. So the second attempt without an id was a duplicate key, and one
 * unreachable-gateway attempt was enough to refuse every later one.
 *
 * The index is now partial, over non-empty strings. These tests run against
 * the suite's own in-memory database and nothing else.
 */

const OLD_INDEX = 'one_payment_per_provider_id';
const NEW_INDEX = 'one_payment_per_real_provider_id';

const row = (overrides = {}) => ({
  booking: new mongoose.Types.ObjectId(),
  seller: new mongoose.Types.ObjectId(),
  amount: 250_000,
  currency: 'INR',
  provider: 'mock',
  method: 'UPI',
  requestedBy: new mongoose.Types.ObjectId(),
  status: PAYMENT_TXN_STATUS.INITIATED,
  idempotencyKey: `spacepay-${new mongoose.Types.ObjectId()}`,
  ...overrides,
});

const indexNamed = async (name) => (await SpacePayment.collection.indexes()).find((index) => index.name === name);

describe('the schema index', () => {
  it('is unique, and applies only to a non-empty string id', async () => {
    await SpacePayment.init();

    const index = await indexNamed(NEW_INDEX);
    expect(index).toBeTruthy();
    expect(index.key).toEqual({ providerPaymentId: 1 });
    expect(index.unique).toBe(true);
    expect(index.sparse).toBeUndefined();
    expect(index.partialFilterExpression).toEqual({ providerPaymentId: { $type: 'string', $gt: '' } });

    // The sparse one is gone from the schema.
    expect(SpacePayment.schema.indexes().some(([, options]) => options.name === OLD_INDEX)).toBe(false);
  });

  it('allows any number of attempts with no gateway id', async () => {
    await SpacePayment.init();

    // Null by default, null stated, and the empty string: none is a real id.
    const created = await SpacePayment.create([
      row(),
      row(),
      row({ providerPaymentId: null }),
      row({ providerPaymentId: null, status: PAYMENT_TXN_STATUS.FAILED }),
      row({ providerPaymentId: '' }),
      row({ providerPaymentId: '' }),
    ]);

    expect(created).toHaveLength(6);
    expect(await SpacePayment.countDocuments({ providerPaymentId: null })).toBe(4);
    expect(await SpacePayment.countDocuments({ providerPaymentId: '' })).toBe(2);
  });

  it('still refuses a second attempt with the same real gateway id', async () => {
    await SpacePayment.init();
    await SpacePayment.create(row({ providerPaymentId: 'mock_pay_unique_1' }));

    await expect(SpacePayment.create(row({ providerPaymentId: 'mock_pay_unique_1' }))).rejects.toMatchObject({
      code: 11000,
    });
    // Assigning an id that is already taken is refused as well.
    const later = await SpacePayment.create(row());
    later.providerPaymentId = 'mock_pay_unique_1';
    await expect(later.save()).rejects.toMatchObject({ code: 11000 });

    expect(await SpacePayment.countDocuments({ providerPaymentId: 'mock_pay_unique_1' })).toBe(1);
  });

  it('lets different real ids, and id-less attempts beside them, coexist', async () => {
    await SpacePayment.init();

    await SpacePayment.create([
      row({ providerPaymentId: 'mock_pay_a' }),
      row({ providerPaymentId: 'mock_pay_b' }),
      row(),
      row(),
    ]);

    expect(await SpacePayment.countDocuments()).toBe(4);
  });

  it('keeps the double-submit guard: one attempt per idempotency key', async () => {
    await SpacePayment.init();
    const first = row();
    await SpacePayment.create(first);

    await expect(SpacePayment.create(row({ idempotencyKey: first.idempotencyKey }))).rejects.toMatchObject({
      code: 11000,
    });
  });
});

describe('migration 023', () => {
  const logger = { info: vi.fn() };

  /** The collection as production has it after 020: the old sparse index, and not the new one. */
  async function asBuiltBy020() {
    await SpacePayment.createCollection().catch(() => {});
    await SpacePayment.collection.dropIndexes().catch(() => {});
    await SpacePayment.collection.createIndex(
      { providerPaymentId: 1 },
      { unique: true, sparse: true, name: OLD_INDEX },
    );
  }

  it('names itself and the two indexes it is about', () => {
    expect(migration.name).toBe('023-space-payment-provider-id-index');
    expect(migration.OLD_INDEX).toBe(OLD_INDEX);
    expect(migration.NEW_INDEX).toBe(NEW_INDEX);
  });

  it('reproduces the defect it fixes: under the old index a second id-less attempt is refused', async () => {
    await asBuiltBy020();

    // Raw inserts, so the null Mongoose would write by default is stated here.
    await SpacePayment.collection.insertOne(row({ providerPaymentId: null }));
    await expect(SpacePayment.collection.insertOne(row({ providerPaymentId: null }))).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('replaces the sparse index with the partial one, keeping existing rows', async () => {
    await asBuiltBy020();
    await SpacePayment.collection.insertOne(row({ providerPaymentId: null }));
    await SpacePayment.collection.insertOne(row({ providerPaymentId: 'mock_pay_existing' }));

    await migration.up({ logger });

    expect(await indexNamed(OLD_INDEX)).toBeUndefined();
    const index = await indexNamed(NEW_INDEX);
    expect(index.unique).toBe(true);
    expect(index.partialFilterExpression).toEqual({ providerPaymentId: { $type: 'string', $gt: '' } });
    expect(await SpacePayment.countDocuments()).toBe(2);

    // What was refused before is accepted now, and a real id is still unique.
    await SpacePayment.create(row());
    await SpacePayment.create(row());
    await expect(SpacePayment.create(row({ providerPaymentId: 'mock_pay_existing' }))).rejects.toMatchObject({
      code: 11000,
    });
  });

  it('is safe to run again', async () => {
    await asBuiltBy020();

    await migration.up({ logger });
    const first = (await SpacePayment.collection.indexes()).map((index) => index.name).sort();

    await migration.up({ logger });
    await migration.up({ logger });
    const again = (await SpacePayment.collection.indexes()).map((index) => index.name).sort();

    expect(again).toEqual(first);
    expect(again).toContain(NEW_INDEX);
    expect(again).not.toContain(OLD_INDEX);
  });

  it('builds the index on a database that never had the old one', async () => {
    await SpacePayment.createCollection().catch(() => {});
    await SpacePayment.collection.dropIndexes().catch(() => {});

    await migration.up({ logger });

    expect(await indexNamed(NEW_INDEX)).toBeTruthy();
    expect(await indexNamed(OLD_INDEX)).toBeUndefined();
  });
});
