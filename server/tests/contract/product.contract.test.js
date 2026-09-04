import { describe, it, expect } from 'vitest';
import Product from '../../src/models/Product.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import productService, {
  ContractNotImplementedError,
  buildVisibilityFilter,
  resolveUnitPrice,
  assertOwnership,
  assertOrderable,
  productStateMachine,
} from '../../src/services/product.service.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';
import { makeSeller, makeProduct, b2bConfig } from '../helpers/factories.js';

/**
 * ==========================================================================
 *  CONTRACT LOCK
 *
 *  These specs exist to FAIL when someone changes a frozen shape without the
 *  cross-team conversation. They are not testing behaviour for its own sake —
 *  they are the enforcement mechanism behind docs/MODULE_OWNERSHIP.md.
 *
 *  A failure here means: stop, talk to the other engineer, then update this
 *  file deliberately as part of the same change.
 * ==========================================================================
 */

describe('LOCK: frozen Product schema shape', () => {
  it('keeps the one-product architecture — b2c and b2b are EMBEDDED (§8, §68.6)', () => {
    const b2c = Product.schema.path('b2c');
    const b2b = Product.schema.path('b2b');

    // Single sub-documents on one product, not references to other collections.
    expect(b2c.instance).toBe('Embedded');
    expect(b2b.instance).toBe('Embedded');

    // If either becomes an ObjectId ref, the one-product rule has been broken.
    expect(b2c.options.ref).toBeUndefined();
    expect(b2b.options.ref).toBeUndefined();
  });

  it('keeps the contract fields both engineers depend on', () => {
    const required = [
      'seller',
      'sku',
      'category',
      'channels',
      'b2c',
      'b2b',
      'inventoryMode',
      'status',
    ];
    for (const path of required) {
      expect(Product.schema.path(path), `Product.${path} was removed`).toBeTruthy();
    }
  });

  it('keeps the B2B fields Person 1 builds RFQ, quote and chat against (§12)', () => {
    const b2b = Product.schema.path('b2b').schema;
    for (const field of [
      'wholesalePrice',
      'moq',
      'tierPrices',
      'leadTimeDays',
      'rfqEnabled',
      'negotiationEnabled',
      'chatEnabled',
    ]) {
      expect(b2b.path(field), `b2b.${field} was removed`).toBeTruthy();
    }
  });

  it('keeps the B2C fields Person 1 builds retail against (§11)', () => {
    const b2c = Product.schema.path('b2c').schema;
    for (const field of ['mrp', 'retailPrice', 'offerPrice', 'returnAvailable']) {
      expect(b2c.path(field), `b2c.${field} was removed`).toBeTruthy();
    }
  });

  it('keeps SKU uniqueness scoped to the seller, not global', () => {
    const compound = Product.schema
      .indexes()
      .find(([fields]) => fields.seller === 1 && fields.sku === 1);

    expect(compound, 'the seller+sku index was removed').toBeTruthy();
    expect(compound[1].unique).toBe(true);
  });

  it('keeps money as integers — no schema path may accept a float price', async () => {
    const { seller } = await makeSeller();
    await expect(
      makeProduct({
        seller,
        channels: [CHANNELS.B2B],
        b2b: b2bConfig({ wholesalePrice: 210.5 }),
      }),
    ).rejects.toThrow(/integer number of minor units/);
  });
});

describe('LOCK: frozen SellerProfile shape', () => {
  it('keeps one seller profile per user — the single identity rule (§1, §68.1)', () => {
    expect(SellerProfile.schema.path('user').options.unique).toBe(true);
  });

  it('keeps account-level channel capability', () => {
    expect(SellerProfile.schema.path('sellingChannels')).toBeTruthy();
    expect(SellerProfile.schema.path('status')).toBeTruthy();
  });
});

describe('LOCK: productService public surface', () => {
  it('exposes every function the contract promises', () => {
    const promised = [
      'assertOwnership',
      'isOwnedBy',
      'isInChannel',
      'getChannelConfig',
      'getB2CConfig',
      'getB2BConfig',
      'isRfqEnabled',
      'isChatEnabled',
      'isNegotiationEnabled',
      'buildVisibilityFilter',
      'isVisibleTo',
      'assertVisibleTo',
      'resolveUnitPrice',
      'assertMeetsMoq',
      'assertOrderable',
      'getInventoryMode',
      'usesSharedInventory',
      'getForSeller',
      'getForBuyer',
      'list',
      'create',
      'update',
      'configureChannel',
      'setB2CConfig',
      'setB2BConfig',
      'transitionStatus',
      'submitForApproval',
      'reviewProduct',
    ];
    for (const fn of promised) {
      expect(typeof productService[fn], `productService.${fn} is missing`).toBe('function');
    }
  });

  it('is frozen, so a consumer cannot monkey-patch the contract', () => {
    expect(Object.isFrozen(productService)).toBe(true);
  });

  it('has every declared mutation IMPLEMENTED as of Phase C', async () => {
    // These eight were declared-only through Phase B and threw
    // ContractNotImplementedError. Phase C implemented them. This spec is the
    // deliberate update that records that change - it was edited as part of the
    // same commit that filled the bodies in, which is the contract process.
    for (const fn of [
      'create',
      'update',
      'configureChannel',
      'setB2CConfig',
      'setB2BConfig',
      'transitionStatus',
      'submitForApproval',
      'reviewProduct',
    ]) {
      let raised = null;
      try {
        await productService[fn]();
      } catch (error) {
        raised = error;
      }
      expect(raised, `${fn} should be callable`).not.toBeNull();
      expect(raised.name, `${fn} is still a stub`).not.toBe('ContractNotImplementedError');
    }
  });

  it('still exports ContractNotImplementedError for future seams', () => {
    // order.service.js raises the same class for its Person 2 inventory and
    // payment seams, so the type remains part of the contract.
    expect(typeof ContractNotImplementedError).toBe('function');
    const error = new ContractNotImplementedError('someFuture', 'Phase X', 'Person 2');
    expect(error.message).toMatch(/Phase X, owned by Person 2/);
  });

  it('refuses a mutation with no seller rather than writing anything', async () => {
    // The precondition is real, not a signature formality.
    await expect(
      productService.create({ name: 'X', sku: 'X-1' }, undefined),
    ).rejects.toThrow();
  });
});

describe('CONTRACT: seller ownership (§33, §68.14-15)', () => {
  it('accepts the owner', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller });
    expect(assertOwnership(product, seller._id.toString())).toBe(product);
  });

  it('rejects another seller with 404, not 403', async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const productOfB = await makeProduct({ seller: b.seller });

    try {
      assertOwnership(productOfB, a.seller._id.toString());
      throw new Error('should have thrown');
    } catch (error) {
      expect(error.statusCode).toBe(404);
    }
  });

  it('getForSeller refuses to load another seller’s product', async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const productOfB = await makeProduct({ seller: b.seller });

    await expect(
      productService.getForSeller(productOfB._id.toString(), a.seller._id.toString()),
    ).rejects.toThrow(/not found/i);
  });
});

describe('CONTRACT: visibility is server-side (§14, §68.42)', () => {
  it('filters to the channel and to sellable statuses', () => {
    const filter = buildVisibilityFilter({ channel: CHANNELS.B2B });
    expect(filter.channels).toBe(CHANNELS.B2B);
    expect(filter.status.$in).toEqual([PRODUCT_STATUS.PUBLISHED]);
  });

  it('drops the status filter only for a seller dashboard query', () => {
    const filter = buildVisibilityFilter({ channel: CHANNELS.B2C, includeUnpublished: true });
    expect(filter.status).toBeUndefined();
  });

  it('a B2C buyer never receives a B2B-only listing', async () => {
    const { seller } = await makeSeller();
    const wholesaleOnly = await makeProduct({ seller, channels: [CHANNELS.B2B] });
    wholesaleOnly.status = PRODUCT_STATUS.PUBLISHED;
    await wholesaleOnly.save();

    const visible = await Product.find(buildVisibilityFilter({ channel: CHANNELS.B2C }));
    expect(visible.map((p) => p._id.toString())).not.toContain(wholesaleOnly._id.toString());
  });

  it('a B2B buyer never receives a B2C-only listing', async () => {
    const { seller } = await makeSeller();
    const retailOnly = await makeProduct({ seller, channels: [CHANNELS.B2C] });
    retailOnly.status = PRODUCT_STATUS.PUBLISHED;
    await retailOnly.save();

    const visible = await Product.find(buildVisibilityFilter({ channel: CHANNELS.B2B }));
    expect(visible.map((p) => p._id.toString())).not.toContain(retailOnly._id.toString());
  });

  it('a BOTH product appears in both marketplaces — one document, two audiences', async () => {
    const { seller } = await makeSeller();
    const both = await makeProduct({ seller, channels: [CHANNELS.B2C, CHANNELS.B2B] });
    both.status = PRODUCT_STATUS.PUBLISHED;
    await both.save();

    const retail = await Product.find(buildVisibilityFilter({ channel: CHANNELS.B2C }));
    const wholesale = await Product.find(buildVisibilityFilter({ channel: CHANNELS.B2B }));

    expect(retail.map((p) => p._id.toString())).toContain(both._id.toString());
    expect(wholesale.map((p) => p._id.toString())).toContain(both._id.toString());
    // Still exactly ONE product document (§68.6).
    expect(await Product.countDocuments({ seller: seller._id })).toBe(1);
  });

  it('an unpublished product is invisible to buyers in either channel', async () => {
    const { seller } = await makeSeller();
    const draft = await makeProduct({ seller, channels: [CHANNELS.B2C, CHANNELS.B2B] });
    expect(draft.status).toBe(PRODUCT_STATUS.DRAFT);

    const retail = await Product.find(buildVisibilityFilter({ channel: CHANNELS.B2C }));
    expect(retail).toHaveLength(0);
  });
});

describe('CONTRACT: pricing boundary (§11, §12, §68.13)', () => {
  it('prices B2C from the offer price when present', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller });

    const quote = resolveUnitPrice(product, { channel: CHANNELS.B2C, quantity: 3 });
    expect(quote.unitPrice).toBe(toMinor('229.00')); // offerPrice, not retailPrice
    expect(quote.lineTotal).toBe(toMinor('229.00') * 3);
    expect(quote.tierApplied).toBeNull();
  });

  it('prices B2B from the resolved tier band', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });

    expect(resolveUnitPrice(product, { channel: CHANNELS.B2B, quantity: 60 }).unitPrice).toBe(
      toMinor('210.00'),
    );
    const bulk = resolveUnitPrice(product, { channel: CHANNELS.B2B, quantity: 500 });
    expect(bulk.unitPrice).toBe(toMinor('180.00'));
    expect(bulk.tierApplied).toBe('500-+');
    expect(bulk.lineTotal).toBe(toMinor('180.00') * 500);
  });

  it('returns integers only — never a float reaches a caller', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });
    const quote = resolveUnitPrice(product, { channel: CHANNELS.B2B, quantity: 137 });

    expect(Number.isInteger(quote.unitPrice)).toBe(true);
    expect(Number.isInteger(quote.lineTotal)).toBe(true);
  });

  it('refuses to price a channel the product is not offered in', async () => {
    const { seller } = await makeSeller();
    const retailOnly = await makeProduct({ seller, channels: [CHANNELS.B2C] });

    expect(() => resolveUnitPrice(retailOnly, { channel: CHANNELS.B2B, quantity: 100 })).toThrow(
      /not available for wholesale/,
    );
  });

  it('enforces MOQ before it will price a wholesale line (§68.12)', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });

    expect(() => resolveUnitPrice(product, { channel: CHANNELS.B2B, quantity: 49 })).toThrow(
      /Minimum order quantity for this product is 50/,
    );
  });

  it('enforces a maximum order quantity when the seller set one', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({
      seller,
      channels: [CHANNELS.B2B],
      b2b: b2bConfig({ maxOrderQuantity: 1000 }),
    });

    expect(() => resolveUnitPrice(product, { channel: CHANNELS.B2B, quantity: 5000 })).toThrow(
      /Maximum order quantity/,
    );
  });
});

describe('CONTRACT: orderability composes visibility, channel and MOQ', () => {
  it('accepts a valid wholesale line', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });
    product.status = PRODUCT_STATUS.PUBLISHED;
    await product.save();

    expect(assertOrderable(product, { channel: CHANNELS.B2B, quantity: 100 })).toBe(true);
  });

  it('rejects a line against an unpublished product', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });

    expect(() => assertOrderable(product, { channel: CHANNELS.B2B, quantity: 100 })).toThrow(
      /not found/i,
    );
  });
});

describe('CONTRACT: product lifecycle (§4, §67, §68.16-17)', () => {
  it('has NO path from DRAFT straight to PUBLISHED', () => {
    expect(productStateMachine.can(PRODUCT_STATUS.DRAFT, PRODUCT_STATUS.PUBLISHED)).toBe(false);
  });

  it('reaches the marketplace only through review', () => {
    expect(productStateMachine.can(PRODUCT_STATUS.DRAFT, PRODUCT_STATUS.PENDING_REVIEW)).toBe(true);
    expect(
      productStateMachine.can(PRODUCT_STATUS.PENDING_REVIEW, PRODUCT_STATUS.APPROVED),
    ).toBe(true);
    expect(productStateMachine.can(PRODUCT_STATUS.APPROVED, PRODUCT_STATUS.PUBLISHED)).toBe(true);
  });

  it('treats ARCHIVED as terminal', () => {
    expect(productStateMachine.isTerminal(PRODUCT_STATUS.ARCHIVED)).toBe(true);
  });

  it('considers only PUBLISHED sellable', () => {
    for (const status of Object.values(PRODUCT_STATUS)) {
      expect(productService.isSellable({ status })).toBe(status === PRODUCT_STATUS.PUBLISHED);
    }
  });
});

describe('CONTRACT: B2B capability gates for Person 1 buyer flows (§21)', () => {
  it('reports RFQ, chat and negotiation availability only for live listings', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });

    // DRAFT: capability flags are on, but the listing is not live.
    expect(productService.isRfqEnabled(product)).toBe(false);
    expect(productService.isChatEnabled(product)).toBe(false);

    product.status = PRODUCT_STATUS.PUBLISHED;
    await product.save();

    expect(productService.isRfqEnabled(product)).toBe(true);
    expect(productService.isChatEnabled(product)).toBe(true);
    expect(productService.isNegotiationEnabled(product)).toBe(true);
  });

  it('reports false for a retail-only listing', async () => {
    const { seller } = await makeSeller();
    const retailOnly = await makeProduct({ seller, channels: [CHANNELS.B2C] });
    retailOnly.status = PRODUCT_STATUS.PUBLISHED;
    await retailOnly.save();

    expect(productService.isRfqEnabled(retailOnly)).toBe(false);
    expect(productService.isChatEnabled(retailOnly)).toBe(false);
  });

  it('honours a seller switching RFQ off on a live listing', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({
      seller,
      channels: [CHANNELS.B2B],
      b2b: b2bConfig({ rfqEnabled: false }),
    });
    product.status = PRODUCT_STATUS.PUBLISHED;
    await product.save();

    expect(productService.isRfqEnabled(product)).toBe(false);
    expect(productService.isChatEnabled(product)).toBe(true);
  });
});

describe('CONTRACT: inventory boundary (§43, §68.11)', () => {
  it('exposes the mode but no stock number', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller });

    expect(productService.getInventoryMode(product)).toBe('SHARED');
    expect(productService.usesSharedInventory(product)).toBe(true);

    // The product service must never grow a stock accessor.
    for (const forbidden of ['getStock', 'reserve', 'decrementStock', 'available']) {
      expect(productService[forbidden], `${forbidden} does not belong here`).toBeUndefined();
    }
  });
});
