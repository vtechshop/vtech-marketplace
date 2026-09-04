import { describe, it, expect } from 'vitest';
import AuditLog, { AUDIT_ACTIONS } from '../../src/models/AuditLog.js';
import {
  recordAudit,
  diff,
  getResourceHistory,
  getSellerHistory,
} from '../../src/services/auditLog.service.js';
import { toMinor } from '../../src/utils/money.js';
import { makeSeller, makeProduct, fakeRequest } from '../helpers/factories.js';

/** Audit trail (§36, §59, §68.45). */

describe('diff', () => {
  it('records only the fields that changed', () => {
    const result = diff(
      { name: 'Old', price: 100, sku: 'A' },
      { name: 'New', price: 100, sku: 'A' },
    );
    expect(result).toEqual({ before: { name: 'Old' }, after: { name: 'New' } });
  });

  it('returns null when nothing changed', () => {
    expect(diff({ a: 1 }, { a: 1 })).toBeNull();
  });

  it('never records a secret', () => {
    const result = diff(
      { password: 'old-hash', name: 'A' },
      { password: 'new-hash', name: 'B' },
    );
    expect(JSON.stringify(result)).not.toContain('old-hash');
    expect(JSON.stringify(result)).not.toContain('new-hash');
    expect(result.after).toEqual({ name: 'B' });
  });
});

describe('recordAudit', () => {
  it('writes an entry with actor, resource and request metadata', async () => {
    const { seller, user } = await makeSeller();
    const req = fakeRequest({
      auth: { userId: user._id.toString(), roles: user.roles, permissions: [] },
      seller,
    });

    const entry = await recordAudit({
      req,
      action: AUDIT_ACTIONS.SELLER_UPDATED,
      resourceType: 'SellerProfile',
      resourceId: seller._id,
      before: { businessName: 'Old Traders' },
      after: { businessName: 'New Traders' },
    });

    expect(entry).toBeTruthy();
    expect(entry.actor.toString()).toBe(user._id.toString());
    expect(entry.seller.toString()).toBe(seller._id.toString());
    expect(entry.before).toEqual({ businessName: 'Old Traders' });
    expect(entry.after).toEqual({ businessName: 'New Traders' });
    expect(entry.metadata.ip).toBe('203.0.113.10');
    expect(entry.metadata.requestId).toBe('test-request-id');
  });

  it('skips a no-op change rather than writing noise', async () => {
    const { seller } = await makeSeller();
    const entry = await recordAudit({
      action: AUDIT_ACTIONS.SELLER_UPDATED,
      resourceType: 'SellerProfile',
      resourceId: seller._id,
      before: { businessName: 'Same' },
      after: { businessName: 'Same' },
    });

    expect(entry).toBeNull();
    expect(await AuditLog.countDocuments()).toBe(0);
  });

  it('captures a price change with both values (§59)', async () => {
    const { seller } = await makeSeller();
    const product = await makeProduct({ seller });

    await recordAudit({
      seller: seller._id,
      action: AUDIT_ACTIONS.PRODUCT_PRICE_UPDATED,
      resourceType: 'Product',
      resourceId: product._id,
      before: { retailPrice: toMinor('249.00') },
      after: { retailPrice: toMinor('199.00') },
    });

    const [entry] = await getResourceHistory('Product', product._id);
    expect(entry.before.retailPrice).toBe(24900);
    expect(entry.after.retailPrice).toBe(19900);
  });

  it('requires an action and a resource type', async () => {
    await expect(recordAudit({ resourceType: 'Product' })).rejects.toThrow(TypeError);
    await expect(recordAudit({ action: AUDIT_ACTIONS.LOGIN })).rejects.toThrow(TypeError);
  });

  it('does not fail the business action when the write fails', async () => {
    // An unknown action violates the enum; the service must swallow it.
    const result = await recordAudit({
      action: 'NOT_A_REAL_ACTION',
      resourceType: 'Product',
      after: { a: 1 },
    });
    expect(result).toBeNull();
  });
});

describe('append-only enforcement', () => {
  it('refuses to update an entry', async () => {
    const { seller } = await makeSeller();
    const entry = await recordAudit({
      seller: seller._id,
      action: AUDIT_ACTIONS.PRODUCT_CREATED,
      resourceType: 'Product',
      after: { name: 'A' },
    });

    await expect(
      AuditLog.updateOne({ _id: entry._id }, { $set: { message: 'tampered' } }),
    ).rejects.toThrow(/append-only/);
  });

  it('refuses to delete an entry', async () => {
    const { seller } = await makeSeller();
    const entry = await recordAudit({
      seller: seller._id,
      action: AUDIT_ACTIONS.PRODUCT_CREATED,
      resourceType: 'Product',
      after: { name: 'A' },
    });

    await expect(AuditLog.deleteOne({ _id: entry._id })).rejects.toThrow(/append-only/);
    await expect(AuditLog.deleteMany({})).rejects.toThrow(/append-only/);
  });

  it('refuses to re-save a loaded entry', async () => {
    const { seller } = await makeSeller();
    await recordAudit({
      seller: seller._id,
      action: AUDIT_ACTIONS.PRODUCT_CREATED,
      resourceType: 'Product',
      after: { name: 'A' },
    });

    const loaded = await AuditLog.findOne();
    loaded.message = 'tampered';
    await expect(loaded.save()).rejects.toThrow(/append-only/);
  });
});

describe('history queries', () => {
  it('scopes history to one seller (§33)', async () => {
    const a = await makeSeller();
    const b = await makeSeller();

    await recordAudit({
      seller: a.seller._id,
      action: AUDIT_ACTIONS.PRODUCT_CREATED,
      resourceType: 'Product',
      after: { name: 'A product' },
    });
    await recordAudit({
      seller: b.seller._id,
      action: AUDIT_ACTIONS.PRODUCT_CREATED,
      resourceType: 'Product',
      after: { name: 'B product' },
    });

    const historyOfA = await getSellerHistory(a.seller._id);
    expect(historyOfA).toHaveLength(1);
    expect(historyOfA[0].after.name).toBe('A product');
  });

  it('returns newest first', async () => {
    const { seller } = await makeSeller();
    for (const name of ['first', 'second', 'third']) {
      await recordAudit({
        seller: seller._id,
        action: AUDIT_ACTIONS.PRODUCT_UPDATED,
        resourceType: 'Product',
        after: { name },
      });
    }

    const history = await getSellerHistory(seller._id);
    expect(history[0].after.name).toBe('third');
  });
});
