import { describe, it, expect } from 'vitest';
import Product from '../../src/models/Product.js';
import productService, {
  toContractShape,
  toContractShapeList,
  isContractShape,
  resolveTierBand,
  resolveUnitPrice,
  assertOwnership,
  assertOrderable,
  buildVisibilityFilter,
  PRODUCT_DTO_FIELDS,
  FORBIDDEN_DTO_KEYS,
} from '../../src/services/product.service.js';
import { CHANNELS, PRODUCT_STATUS, INVENTORY_MODE } from '../../src/constants/status.js';
import { toMinor } from '../../src/utils/money.js';
import { makeSeller, makeProduct, b2bConfig } from '../helpers/factories.js';

/**
 * ==========================================================================
 *  CONTRACT LOCK — the DTO
 *
 *  Person 1 codes against this shape. If it drifts, their modules break in
 *  ways that only surface at runtime. These specs make drift a build failure.
 * ==========================================================================
 */

async function publishedBoth(seller) {
  const product = await makeProduct({ seller, channels: [CHANNELS.B2C, CHANNELS.B2B] });
  product.status = PRODUCT_STATUS.PUBLISHED;
  await product.save();
  return product;
}

describe('LOCK: DTO shape is stable', () => {
  it('exposes exactly the locked field list — no more, no less', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(Object.keys(dto).sort()).toEqual([...PRODUCT_DTO_FIELDS].sort());
  });

  it('produces the same key set regardless of how the document was loaded', async () => {
    const { seller } = await makeSeller();
    const created = await publishedBoth(seller);

    const fromCreate = toContractShape(created);
    const fromFind = toContractShape(await Product.findById(created._id));
    const fromLean = toContractShape(await Product.findById(created._id).lean());

    expect(Object.keys(fromFind)).toEqual(Object.keys(fromCreate));
    expect(Object.keys(fromLean)).toEqual(Object.keys(fromCreate));
    expect(fromFind).toEqual(fromCreate);
  });

  it('is JSON-serialisable and survives a round trip unchanged', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(JSON.parse(JSON.stringify(dto))).toEqual(dto);
  });

  it('identifies itself via isContractShape', async () => {
    const { seller } = await makeSeller();
    const product = await publishedBoth(seller);

    expect(isContractShape(toContractShape(product))).toBe(true);
    expect(isContractShape(product)).toBe(false);
    expect(isContractShape(null)).toBe(false);
  });

  it('returns null for a null product rather than an empty husk', () => {
    expect(toContractShape(null)).toBeNull();
    expect(toContractShapeList(null)).toEqual([]);
  });

  it('is idempotent — projecting a DTO again yields the same DTO', async () => {
    const { seller } = await makeSeller();
    const once = toContractShape(await publishedBoth(seller));
    expect(toContractShape(once)).toEqual(once);
  });
});

describe('LOCK: required fields are present', () => {
  it('carries identity as plain strings, never ObjectIds', async () => {
    const { seller } = await makeSeller();
    const product = await publishedBoth(seller);
    const dto = toContractShape(product);

    expect(typeof dto.id).toBe('string');
    expect(typeof dto.seller).toBe('string');
    expect(typeof dto.category).toBe('string');
    expect(dto.id).toBe(product._id.toString());
    expect(dto.seller).toBe(seller._id.toString());
  });

  it('carries every B2C field of the frozen schema (§11)', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    const schemaFields = Object.keys(Product.schema.path('b2c').schema.paths)
      .map((path) => path.split('.')[0])
      .filter((field) => field !== '_id');

    for (const field of new Set(schemaFields)) {
      expect(dto.b2c, `b2c.${field} missing from the DTO`).toHaveProperty(field);
    }
  });

  it('carries every B2B field of the frozen schema (§12)', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    const schemaFields = Object.keys(Product.schema.path('b2b').schema.paths)
      .map((path) => path.split('.')[0])
      .filter((field) => field !== '_id');

    for (const field of new Set(schemaFields)) {
      expect(dto.b2b, `b2b.${field} missing from the DTO`).toHaveProperty(field);
    }
  });

  it('carries the B2B fields Person 1 builds RFQ, quote and chat against', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(dto.b2b.moq).toBe(50);
    expect(dto.b2b.tierPrices).toHaveLength(3);
    expect(dto.b2b.leadTimeDays).toBe(15);
    expect(dto.b2b.rfqEnabled).toBe(true);
    expect(dto.b2b.negotiationEnabled).toBe(true);
    expect(dto.b2b.chatEnabled).toBe(true);
  });

  it('preserves nested contact and terms structures', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(
      await makeProduct({
        seller,
        channels: [CHANNELS.B2B],
        b2b: b2bConfig({
          contact: { personName: 'A Buyer Contact', designation: 'Sales Head' },
          terms: { payment: '50% advance', delivery: 'FOB Chennai' },
        }),
      }),
    );

    expect(dto.b2b.contact.personName).toBe('A Buyer Contact');
    expect(dto.b2b.contact.designation).toBe('Sales Head');
    expect(dto.b2b.terms.payment).toBe('50% advance');
    expect(dto.b2b.terms.delivery).toBe('FOB Chennai');
  });

  it('renders dates as ISO strings, not mutable Date objects', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(typeof dto.createdAt).toBe('string');
    expect(dto.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T/);
    expect(dto.createdAt instanceof Date).toBe(false);
    expect(dto.archivedAt).toBeNull();
  });
});

describe('LOCK: Mongoose internals are not exposed', () => {
  it('carries none of the forbidden keys', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    for (const key of FORBIDDEN_DTO_KEYS) {
      expect(dto[key], `DTO leaked '${key}'`).toBeUndefined();
    }
  });

  it('has no document behaviour anywhere in the tree', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    for (const node of [dto, dto.b2c, dto.b2b, dto.b2b.contact, dto.b2b.terms]) {
      expect(typeof node.save).not.toBe('function');
      expect(typeof node.toObject).not.toBe('function');
      expect(typeof node.populate).not.toBe('function');
    }
  });

  it('is deep-frozen — a consumer cannot mutate it', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(Object.isFrozen(dto)).toBe(true);
    expect(Object.isFrozen(dto.b2c)).toBe(true);
    expect(Object.isFrozen(dto.b2b)).toBe(true);
    expect(Object.isFrozen(dto.b2b.tierPrices)).toBe(true);
    expect(Object.isFrozen(dto.b2b.tierPrices[0])).toBe(true);
    expect(Object.isFrozen(dto.channels)).toBe(true);
  });

  it('silently ignores a write attempt rather than corrupting the source', async () => {
    const { seller } = await makeSeller();
    const product = await publishedBoth(seller);
    const dto = toContractShape(product);
    const original = dto.b2b.wholesalePrice;

    // Non-strict mode: the assignment is a no-op rather than a throw.
    try {
      dto.b2b.wholesalePrice = 1;
      dto.b2b.tierPrices.push({ minQuantity: 1, maxQuantity: 2, unitPrice: 1 });
    } catch {
      // Strict mode throws; either behaviour is acceptable.
    }

    expect(dto.b2b.wholesalePrice).toBe(original);
    expect(dto.b2b.tierPrices).toHaveLength(3);
  });

  it('mutating a DTO cannot reach the database', async () => {
    const { seller } = await makeSeller();
    const product = await publishedBoth(seller);
    const dto = toContractShape(product);

    try {
      dto.b2b.wholesalePrice = 1;
    } catch {
      /* frozen */
    }

    const reloaded = await Product.findById(product._id);
    expect(reloaded.b2b.wholesalePrice).toBe(toMinor('210.00'));
  });

  it('copies arrays rather than aliasing the document’s own arrays', async () => {
    const { seller } = await makeSeller();
    const product = await publishedBoth(seller);
    const dto = toContractShape(product);

    // The document is still fully mutable; the DTO must not track it.
    product.channels.push('B2C');
    expect(dto.channels).toEqual([CHANNELS.B2C, CHANNELS.B2B]);
  });
});

describe('LOCK: B2C/B2B configuration remains embedded', () => {
  it('nests both configurations inside the one DTO — not as references', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(typeof dto.b2c).toBe('object');
    expect(typeof dto.b2b).toBe('object');
    // If either became a ref, it would project as a bare id string.
    expect(typeof dto.b2c).not.toBe('string');
    expect(typeof dto.b2b).not.toBe('string');
    expect(dto.b2c.retailPrice).toBe(toMinor('249.00'));
    expect(dto.b2b.wholesalePrice).toBe(toMinor('210.00'));
  });

  it('nulls the absent channel rather than inventing an empty config', async () => {
    const { seller } = await makeSeller();
    const retailOnly = toContractShape(await makeProduct({ seller, channels: [CHANNELS.B2C] }));

    expect(retailOnly.b2b).toBeNull();
    expect(retailOnly.b2c).not.toBeNull();
    expect(retailOnly.channels).toEqual([CHANNELS.B2C]);
  });

  it('scopes to one channel when asked — a retail buyer sees no wholesale terms', async () => {
    const { seller } = await makeSeller();
    const product = await publishedBoth(seller);

    const retailView = toContractShape(product, { channel: CHANNELS.B2C });
    expect(retailView.b2c).not.toBeNull();
    expect(retailView.b2b).toBeNull();

    const wholesaleView = toContractShape(product, { channel: CHANNELS.B2B });
    expect(wholesaleView.b2b).not.toBeNull();
    expect(wholesaleView.b2c).toBeNull();

    // channels[] still reports the truth in both views.
    expect(retailView.channels).toEqual([CHANNELS.B2C, CHANNELS.B2B]);
  });

  it('stays ONE product identity across both channel views', async () => {
    const { seller } = await makeSeller();
    const product = await publishedBoth(seller);

    const retail = toContractShape(product, { channel: CHANNELS.B2C });
    const wholesale = toContractShape(product, { channel: CHANNELS.B2B });

    expect(retail.id).toBe(wholesale.id);
    expect(retail.sku).toBe(wholesale.sku);
    expect(await Product.countDocuments({ seller: seller._id })).toBe(1);
  });

  it('carries the inventory mode but still no stock number', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(dto.inventoryMode).toBe(INVENTORY_MODE.SHARED);
    for (const forbidden of ['stock', 'available', 'reserved', 'quantity', 'onHand']) {
      expect(dto[forbidden], `${forbidden} does not belong on a product DTO`).toBeUndefined();
    }
  });
});

describe('LOCK: money stays integer minor units', () => {
  it('projects every monetary field as an integer', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    const amounts = [
      dto.b2c.mrp,
      dto.b2c.retailPrice,
      dto.b2c.offerPrice,
      dto.b2c.deliveryChargeMinor,
      dto.b2b.wholesalePrice,
      ...dto.b2b.tierPrices.map((tier) => tier.unitPrice),
    ];

    for (const amount of amounts) {
      expect(Number.isInteger(amount), `${amount} is not an integer`).toBe(true);
    }
  });

  it('does not convert paise to rupees anywhere in the projection', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(dto.b2c.retailPrice).toBe(24900); // ₹249.00, not 249
    expect(dto.b2b.tierPrices[2].unitPrice).toBe(18000); // ₹180.00
  });

  it('keeps rates as basis points, not percentages', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(dto.b2c.taxRateBasisPoints).toBe(1800); // 18%, not 0.18
    expect(Number.isInteger(dto.b2c.taxRateBasisPoints)).toBe(true);
  });
});

describe('LOCK: pricing works identically on a DTO and a document', () => {
  it('resolveUnitPrice gives the same answer for both', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });
    const dto = toContractShape(product);

    for (const quantity of [50, 99, 100, 499, 500, 5000]) {
      const fromDoc = resolveUnitPrice(product, { channel: CHANNELS.B2B, quantity });
      const fromDto = resolveUnitPrice(dto, { channel: CHANNELS.B2B, quantity });
      expect(fromDto).toEqual(fromDoc);
    }
  });

  it('the pure band resolver never disagrees with the frozen model method', async () => {
    // The duplication guard: Product.resolveTierPrice cannot be removed (frozen
    // schema) and a DTO cannot carry it, so both paths must agree forever.
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller, channels: [CHANNELS.B2B] });

    for (let quantity = 50; quantity <= 1200; quantity += 7) {
      const band = resolveTierBand(product.b2b, quantity);
      const viaService = band ? band.unitPrice : product.b2b.wholesalePrice;
      const viaModel = product.resolveTierPrice(quantity);
      expect(viaService, `disagreement at quantity ${quantity}`).toBe(viaModel);
    }
  });

  it('enforces MOQ on a DTO exactly as on a document', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await makeProduct({ seller, channels: [CHANNELS.B2B] }));

    expect(() => resolveUnitPrice(dto, { channel: CHANNELS.B2B, quantity: 49 })).toThrow(
      /Minimum order quantity/,
    );
  });

  it('refuses to price a channel scoped out of the DTO', async () => {
    const { seller } = await makeSeller();
    const retailView = toContractShape(await publishedBoth(seller), { channel: CHANNELS.B2C });

    // b2b was withheld, so wholesale pricing is unavailable on this projection.
    expect(() => resolveUnitPrice(retailView, { channel: CHANNELS.B2B, quantity: 100 })).toThrow(
      /not available for wholesale/,
    );
  });
});

describe('LOCK: ownership and visibility rules are unchanged', () => {
  it('assertOwnership still accepts the owner and rejects others, on a DTO', async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const dto = toContractShape(await makeProduct({ seller: a.seller }));

    expect(assertOwnership(dto, a.seller._id.toString())).toBe(dto);
    try {
      assertOwnership(dto, b.seller._id.toString());
      throw new Error('should have thrown');
    } catch (error) {
      expect(error.statusCode).toBe(404);
    }
  });

  it('getForSeller returns a DTO and still refuses another seller', async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const own = await makeProduct({ seller: a.seller });
    const foreign = await makeProduct({ seller: b.seller });

    const dto = await productService.getForSeller(own._id.toString(), a.seller._id.toString());
    expect(isContractShape(dto)).toBe(true);
    expect(dto.id).toBe(own._id.toString());

    await expect(
      productService.getForSeller(foreign._id.toString(), a.seller._id.toString()),
    ).rejects.toThrow(/not found/i);
  });

  it('getDocumentForSeller still returns a live document for the owning service', async () => {
    const a = await makeSeller();
    const product = await makeProduct({ seller: a.seller });

    const doc = await productService.getDocumentForSeller(
      product._id.toString(),
      a.seller._id.toString(),
    );

    expect(typeof doc.save).toBe('function');
    expect(isContractShape(doc)).toBe(false);
  });

  it('getDocumentForSeller applies the same ownership rule', async () => {
    const a = await makeSeller();
    const b = await makeSeller();
    const foreign = await makeProduct({ seller: b.seller });

    await expect(
      productService.getDocumentForSeller(foreign._id.toString(), a.seller._id.toString()),
    ).rejects.toThrow(/not found/i);
  });

  it('getForBuyer returns a channel-scoped DTO and honours visibility', async () => {
    const { seller } = await makeSeller();
    const published = await publishedBoth(seller);
    const draft = await makeProduct({ seller, channels: [CHANNELS.B2B], sku: 'DRAFT-1' });

    const dto = await productService.getForBuyer(published._id.toString(), {
      channel: CHANNELS.B2B,
    });
    expect(isContractShape(dto)).toBe(true);
    expect(dto.b2c).toBeNull(); // scoped away from a wholesale buyer

    await expect(
      productService.getForBuyer(draft._id.toString(), { channel: CHANNELS.B2B }),
    ).rejects.toThrow(/not found/i);
  });

  it('a B2C buyer still cannot fetch a B2B-only listing', async () => {
    const { seller } = await makeSeller();
    const wholesaleOnly = await makeProduct({ seller, channels: [CHANNELS.B2B] });
    wholesaleOnly.status = PRODUCT_STATUS.PUBLISHED;
    await wholesaleOnly.save();

    await expect(
      productService.getForBuyer(wholesaleOnly._id.toString(), { channel: CHANNELS.B2C }),
    ).rejects.toThrow(/not found/i);
  });

  it('list returns DTOs, scoped for buyers and full for the seller dashboard', async () => {
    const { seller } = await makeSeller();
    await publishedBoth(seller);

    const buyerView = await productService.list({ channel: CHANNELS.B2B });
    expect(buyerView.items).toHaveLength(1);
    expect(isContractShape(buyerView.items[0])).toBe(true);
    expect(buyerView.items[0].b2c).toBeNull();

    const sellerView = await productService.list({
      channel: CHANNELS.B2B,
      sellerId: seller._id,
      includeUnpublished: true,
    });
    expect(isContractShape(sellerView.items[0])).toBe(true);
    expect(sellerView.items[0].b2c).not.toBeNull();
    expect(sellerView.items[0].b2b).not.toBeNull();
  });

  it('the visibility filter itself is untouched', () => {
    const filter = buildVisibilityFilter({ channel: CHANNELS.B2B });
    expect(filter.channels).toBe(CHANNELS.B2B);
    expect(filter.status.$in).toEqual([PRODUCT_STATUS.PUBLISHED]);
  });

  it('assertOrderable still composes visibility, channel and MOQ on a DTO', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(assertOrderable(dto, { channel: CHANNELS.B2B, quantity: 100 })).toBe(true);
    expect(() => assertOrderable(dto, { channel: CHANNELS.B2B, quantity: 10 })).toThrow(
      /Minimum order quantity/,
    );
  });
});

describe('LOCK: capability gates read correctly from a DTO', () => {
  it('reports RFQ, chat and negotiation from the projected config', async () => {
    const { seller } = await makeSeller();
    const dto = toContractShape(await publishedBoth(seller));

    expect(productService.isRfqEnabled(dto)).toBe(true);
    expect(productService.isChatEnabled(dto)).toBe(true);
    expect(productService.isNegotiationEnabled(dto)).toBe(true);
  });

  it('honours a disabled gate through the projection', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({
      seller,
      channels: [CHANNELS.B2B],
      b2b: b2bConfig({ rfqEnabled: false }),
    });
    product.status = PRODUCT_STATUS.PUBLISHED;
    await product.save();

    const dto = toContractShape(product);
    expect(productService.isRfqEnabled(dto)).toBe(false);
    expect(productService.isChatEnabled(dto)).toBe(true);
  });
});
