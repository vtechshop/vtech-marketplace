import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * The `vendorPlatformFee` switch in PRODUCTION: OFF by default, and refused
 * until migration 042 (its unique indexes) has been applied. Same lock as
 * `featureSwitchMigrationLock.api.test.js` gives multiSellerCheckout.
 */

const flags = vi.hoisted(() => ({ production: true }));

vi.mock('../../src/config/env.js', async () => {
  const actual = await vi.importActual('../../src/config/env.js');
  return {
    ...actual,
    default: {
      ...actual.default,
      get isProduction() {
        return flags.production;
      },
      get featurePreview() {
        return [];
      },
    },
  };
});

/* eslint-disable import/first */
import Migration from '../../src/models/Migration.js';
import { featureSwitch } from '../../src/constants/featureSwitches.js';
import { setFeature, isFeatureEnabled } from '../../src/services/featureSwitches.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { OWNER_GATED_MIGRATIONS } from '../../scripts/lib/migrationGates.js';
/* eslint-enable import/first */

const KEY = 'vendorPlatformFee';
const MIGRATION = '042-vendor-platform-fee';

beforeEach(async () => {
  flags.production = true;
  await Migration.deleteMany({ name: MIGRATION });
  platformSettingsService.invalidate();
});

describe('vendorPlatformFee in production', () => {
  it('is available, OFF by default, and names migration 042', async () => {
    const entry = featureSwitch(KEY);
    expect(entry.available).toBe(true);
    expect(entry.defaultEnabled).toBe(false);
    expect(entry.requiresMigration).toBe(MIGRATION);
    expect(await isFeatureEnabled(KEY, { fresh: true })).toBe(false);
  });

  it('migration 042 is owner-gated: `npm run migrate` holds it until named', async () => {
    expect(OWNER_GATED_MIGRATIONS[MIGRATION]).toBeTruthy();
    const migration = await import('../../migrations/042-vendor-platform-fee.js');
    expect(migration.name).toBe(MIGRATION);
  });

  it('cannot be turned on before 042 is recorded', async () => {
    await expect(setFeature(KEY, true)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining(MIGRATION),
    });
    platformSettingsService.invalidate();
    expect(await isFeatureEnabled(KEY, { fresh: true })).toBe(false);
  });

  it('can be turned on once 042 is recorded, and off again at any time', async () => {
    await Migration.create({ name: MIGRATION });
    expect((await setFeature(KEY, true)).changed).toBe(true);
    await Migration.deleteMany({ name: MIGRATION });
    expect((await setFeature(KEY, false)).changed).toBe(true);
    platformSettingsService.invalidate();
    expect(await isFeatureEnabled(KEY, { fresh: true })).toBe(false);
  });
});

describe('migration 042 itself', () => {
  it('builds the indexes and creates an empty account per approved seller, idempotently, lapsing nobody', async () => {
    flags.production = false;
    const { makeSeller } = await import('../helpers/factories.js');
    const { default: VendorPlatformFee } = await import('../../src/models/VendorPlatformFee.js');
    const { default: PlatformFeePayment } = await import('../../src/models/PlatformFeePayment.js');
    const { up } = await import('../../migrations/042-vendor-platform-fee.js');
    const logger = { info: () => {}, warn: () => {} };

    const { seller } = await makeSeller();
    const { seller: pending } = await makeSeller({ status: 'PENDING' });
    await up({ logger });
    await up({ logger });

    const accounts = await VendorPlatformFee.find({});
    expect(accounts.map((account) => String(account.seller))).toEqual([String(seller._id)]);
    expect(accounts[0]).toMatchObject({ paidThrough: null, firstDueAt: null });
    expect(String(pending._id)).not.toBe(String(seller._id));

    const names = (await PlatformFeePayment.collection.indexes()).map((index) => index.name);
    expect(names).toEqual(
      expect.arrayContaining([
        'one_fee_attempt_per_idempotency_key',
        'one_fee_payment_per_real_provider_id',
        'one_open_fee_attempt_per_seller',
        'one_applied_fee_per_period',
      ]),
    );
    expect(names).not.toContain('one_paid_fee_per_period');
  });

  it('drops the legacy status-only period index a development database built on boot', async () => {
    flags.production = false;
    const { default: PlatformFeePayment } = await import('../../src/models/PlatformFeePayment.js');
    const { up } = await import('../../migrations/042-vendor-platform-fee.js');
    const logger = { info: () => {}, warn: () => {} };

    // A database built by the earlier code: the old index, and not the new one.
    await PlatformFeePayment.init();
    await PlatformFeePayment.collection.dropIndex('one_applied_fee_per_period');
    await PlatformFeePayment.collection.createIndex(
      { seller: 1, periodFrom: 1 },
      { unique: true, name: 'one_paid_fee_per_period', partialFilterExpression: { status: 'PAID' } },
    );
    await up({ logger });

    const indexes = await PlatformFeePayment.collection.indexes();
    expect(indexes.map((index) => index.name)).not.toContain('one_paid_fee_per_period');
    const applied = indexes.find((index) => index.name === 'one_applied_fee_per_period');
    expect(applied.partialFilterExpression).toEqual({ status: 'PAID', periodFrom: { $type: 'date' } });
  });
});
