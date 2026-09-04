import { describe, it, expect } from 'vitest';
import Product from '../../src/models/Product.js';
import { CHANNELS, INVENTORY_MODE, PRODUCT_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';
import { makeSeller, makeProduct, b2cConfig, b2bConfig } from '../helpers/factories.js';

/**
 * The frozen Product contract (§8, §10-14, §68.6-13).
 *
 * These specs pin the shape both engineers build against. A change that breaks
 * one of them is a cross-team decision, not a local edit.
 */

describe('one product, two configurations (§8)', () => {
  it('stores common data once and both channel configs on ONE document', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({
      seller,
      channels: [CHANNELS.B2C, CHANNELS.B2B],
    });

    expect(product.channels).toEqual([CHANNELS.B2C, CHANNELS.B2B]);
    expect(product.b2c.retailPrice).toBe(toMinor('249.00'));
    expect(product.b2b.wholesalePrice).toBe(toMinor('210.00'));
    expect(product.isRetail).toBe(true);
    expect(product.isWholesale).toBe(true);

    // One document, not two products (§68.6).
    expect(await Product.countDocuments({ seller: seller._id })).toBe(1);
  });

  it('keeps the two configurations independent (§68.9-10)', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2C, CHANNELS.B2B] });

    const wholesaleBefore = product.b2b.wholesalePrice;
    product.b2c.retailPrice = toMinor('199.00');
    product.b2c.offerPrice = toMinor('179.00'); // must stay at or below retail
    await product.save();

    const reloaded = await Product.findById(product._id);
    expect(reloaded.b2c.retailPrice).toBe(toMinor('199.00'));
    expect(reloaded.b2c.offerPrice).toBe(toMinor('179.00'));
    // A retail repricing must never touch the wholesale contract price.
    expect(reloaded.b2b.wholesalePrice).toBe(wholesaleBefore);
  });
});

describe('channel configuration validation (§13, §68.17)', () => {
  it('rejects B2C enabled without a B2C configuration', async () => {
    const { seller } = await makeSeller();
    await expect(
      Product.create({
        seller: seller._id,
        name: 'Incomplete',
        sku: 'INC-1',
        category: seller._id,
        channels: [CHANNELS.B2C],
      }),
    ).rejects.toThrow(/B2C is enabled/);
  });

  it('rejects B2B enabled without a B2B configuration', async () => {
    const { seller } = await makeSeller();
    await expect(
      Product.create({
        seller: seller._id,
        name: 'Incomplete',
        sku: 'INC-2',
        category: seller._id,
        channels: [CHANNELS.B2B],
      }),
    ).rejects.toThrow(/B2B is enabled/);
  });

  it('rejects a configuration for a channel that is switched off', async () => {
    const { seller } = await makeSeller();
    await expect(
      Product.create({
        seller: seller._id,
        name: 'Stray config',
        sku: 'INC-3',
        category: seller._id,
        channels: [CHANNELS.B2C],
        b2c: b2cConfig(),
        b2b: b2bConfig(),
      }),
    ).rejects.toThrow(/B2B configuration is present/);
  });

  it('requires at least one channel', async () => {
    const { seller } = await makeSeller();
    await expect(
      Product.create({
        seller: seller._id,
        name: 'No channel',
        sku: 'INC-4',
        category: seller._id,
        channels: [],
      }),
    ).rejects.toThrow(/at least one selling channel/);
  });
});

describe('money is stored as integer minor units (decision 1)', () => {
  it('rejects a decimal price at the schema level', async () => {
    const { seller } = await makeSeller();
    await expect(
      makeProduct({ seller, b2c: b2cConfig({ retailPrice: 249.5 }) }),
    ).rejects.toThrow(/integer number of minor units/);
  });

  it('stores paise, so no float ever reaches the database', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, b2c: b2cConfig({ retailPrice: toMinor('249.99') }) });

    const raw = await Product.collection.findOne({ _id: product._id });
    expect(raw.b2c.retailPrice).toBe(24999);
    expect(Number.isInteger(raw.b2c.retailPrice)).toBe(true);
  });

  it('rejects a retail price above MRP', async () => {
    const { seller } = await makeSeller();
    await expect(
      makeProduct({
        seller,
        b2c: b2cConfig({ mrp: toMinor('100.00'), retailPrice: toMinor('150.00') }),
      }),
    ).rejects.toThrow(/cannot exceed MRP/);
  });

  it('rejects an offer price above the retail price', async () => {
    const { seller } = await makeSeller();
    await expect(
      makeProduct({
        seller,
        b2c: b2cConfig({ retailPrice: toMinor('200.00'), offerPrice: toMinor('250.00') }),
      }),
    ).rejects.toThrow(/cannot exceed the retail price/);
  });
});

describe('tier pricing (§12, §68.13)', () => {
  it('resolves the band for a quantity, server-side', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });

    // The spec's own worked example.
    expect(product.resolveTierPrice(50)).toBe(toMinor('210.00'));
    expect(product.resolveTierPrice(99)).toBe(toMinor('210.00'));
    expect(product.resolveTierPrice(100)).toBe(toMinor('195.00'));
    expect(product.resolveTierPrice(499)).toBe(toMinor('195.00'));
    expect(product.resolveTierPrice(500)).toBe(toMinor('180.00'));
    expect(product.resolveTierPrice(10_000)).toBe(toMinor('180.00'));
  });

  it('falls back to the base wholesale price below every band', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });
    expect(product.resolveTierPrice(10)).toBe(toMinor('210.00'));
  });

  it('rejects a fractional quantity', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });
    expect(() => product.resolveTierPrice(2.5)).toThrow(TypeError);
    expect(() => product.resolveTierPrice(0)).toThrow(TypeError);
  });

  it('rejects overlapping bands — two prices for one quantity', async () => {
    const { seller } = await makeSeller();
    await expect(
      makeProduct({
        seller,
        channels: [CHANNELS.B2B],
        b2b: b2bConfig({
          tierPrices: [
            { minQuantity: 50, maxQuantity: 150, unitPrice: toMinor('210.00') },
            { minQuantity: 100, maxQuantity: 499, unitPrice: toMinor('195.00') },
          ],
        }),
      }),
    ).rejects.toThrow(/overlap/);
  });

  it('allows only the highest band to be open-ended', async () => {
    const { seller } = await makeSeller();
    await expect(
      makeProduct({
        seller,
        channels: [CHANNELS.B2B],
        b2b: b2bConfig({
          tierPrices: [
            { minQuantity: 50, maxQuantity: null, unitPrice: toMinor('210.00') },
            { minQuantity: 500, maxQuantity: null, unitPrice: toMinor('180.00') },
          ],
        }),
      }),
    ).rejects.toThrow(/Only the highest tier may be open-ended/);
  });

  it('rejects a band that starts below the MOQ', async () => {
    const { seller } = await makeSeller();
    await expect(
      makeProduct({
        seller,
        channels: [CHANNELS.B2B],
        b2b: b2bConfig({
          moq: 50,
          tierPrices: [{ minQuantity: 10, maxQuantity: null, unitPrice: toMinor('210.00') }],
        }),
      }),
    ).rejects.toThrow(/below the MOQ/);
  });

  it('rejects a band ending below where it starts', async () => {
    const { seller } = await makeSeller();
    await expect(
      makeProduct({
        seller,
        channels: [CHANNELS.B2B],
        b2b: b2bConfig({
          tierPrices: [{ minQuantity: 100, maxQuantity: 50, unitPrice: toMinor('210.00') }],
        }),
      }),
    ).rejects.toThrow(/ends below where it begins/);
  });
});

describe('MOQ enforcement (§68.12)', () => {
  it('checks the minimum order quantity server-side', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });

    expect(product.meetsMoq(49)).toBe(false);
    expect(product.meetsMoq(50)).toBe(true);
    expect(product.meetsMoq(1000)).toBe(true);
  });

  it('reports false for a retail-only product', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2C] });
    expect(product.meetsMoq(100)).toBe(false);
    expect(product.resolveTierPrice(100)).toBeNull();
  });
});

describe('defaults and constraints', () => {
  it('starts as a DRAFT with shared inventory', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller });
    expect(product.status).toBe(PRODUCT_STATUS.DRAFT);
    expect(product.inventoryMode).toBe(INVENTORY_MODE.SHARED);
  });

  it('scopes SKU uniqueness to the seller, not globally', async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    await Product.syncIndexes();

    await makeProduct({ seller: a.seller, sku: 'SHARED-SKU' });
    // A different seller may legitimately use the same SKU string.
    await expect(makeProduct({ seller: b.seller, sku: 'SHARED-SKU' })).resolves.toBeTruthy();
    // The same seller may not.
    await expect(makeProduct({ seller: a.seller, sku: 'SHARED-SKU' })).rejects.toThrow();
  });
});
