import { describe, it, expect, beforeEach, vi } from 'vitest';

/**
 * ==========================================================================
 *  A SWITCH THAT NEEDS A MIGRATION FIRST — multi-seller checkout and 041
 * ==========================================================================
 *
 * `multiSellerCheckout` relies on the unique indexes migration 041 builds (one
 * payment attempt per checkout and key; one group per gateway payment). In
 * production indexes exist only once a migration builds them (`autoIndex` is
 * off there), so the switch must refuse to turn ON until 041 is recorded as
 * applied. Turning it OFF is never refused.
 *
 * The service is called as production would call it: `isProduction` is true
 * and FEATURE_PREVIEW is empty, as `config/env.js` makes it in production.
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
/* eslint-enable import/first */

const KEY = 'multiSellerCheckout';
const MIGRATION = '041-checkout-group-indexes';

beforeEach(async () => {
  flags.production = true;
  await Migration.deleteMany({ name: MIGRATION });
  platformSettingsService.invalidate();
});

describe('multiSellerCheckout in production', () => {
  it('is available, OFF by default, and names the migration it needs', async () => {
    const entry = featureSwitch(KEY);
    expect(entry.available).toBe(true);
    expect(entry.defaultEnabled).toBe(false);
    expect(entry.requiresMigration).toBe(MIGRATION);
    expect(await isFeatureEnabled(KEY, { fresh: true })).toBe(false);
  });

  it('cannot be turned on before migration 041 has been applied', async () => {
    await expect(setFeature(KEY, true)).rejects.toMatchObject({
      statusCode: 409,
      message: expect.stringContaining(MIGRATION),
    });
    platformSettingsService.invalidate();
    expect(await isFeatureEnabled(KEY, { fresh: true })).toBe(false);
  });

  it('can be turned on once 041 is recorded, and off again at any time', async () => {
    await Migration.create({ name: MIGRATION });

    const on = await setFeature(KEY, true);
    expect(on.changed).toBe(true);
    platformSettingsService.invalidate();
    expect(await isFeatureEnabled(KEY, { fresh: true })).toBe(true);

    // OFF is never refused, migration or not.
    await Migration.deleteMany({ name: MIGRATION });
    const off = await setFeature(KEY, false);
    expect(off.changed).toBe(true);
    platformSettingsService.invalidate();
    expect(await isFeatureEnabled(KEY, { fresh: true })).toBe(false);
  });

  it('outside production the lock does not apply (indexes are built on boot)', async () => {
    flags.production = false;
    const on = await setFeature(KEY, true);
    expect(on.changed).toBe(true);
    await setFeature(KEY, false);
  });
});
