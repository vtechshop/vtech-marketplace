import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { withTransaction, supportsTransactions } from '../../src/utils/withTransaction.js';
import SellerProfile from '../../src/models/SellerProfile.js';
import { makeSellerUser, makeSeller } from '../helpers/factories.js';

/**
 * Atomicity (§43, §68.22-23).
 *
 * These specs are the reason the harness boots a replica set rather than a
 * standalone mongod. On a standalone every one of them would fail — which is
 * exactly the production behaviour we need to catch here rather than there.
 */

describe('transaction support', () => {
  it('runs against a replica set, so transactions are meaningful', async () => {
    expect(await supportsTransactions()).toBe(true);
  });
});

describe('withTransaction', () => {
  it('commits every write when the callback resolves', async () => {
    const user = await makeSellerUser();

    const created = await withTransaction(async (session) => {
      const [seller] = await SellerProfile.create(
        [
          {
            user: user._id,
            businessName: 'Atomic Traders',
            slug: 'atomic-traders',
            sellerType: 'MANUFACTURER',
          },
        ],
        { session },
      );
      return seller;
    });

    expect(created).toBeTruthy();
    expect(await SellerProfile.countDocuments({ user: user._id })).toBe(1);
  });

  it('rolls back EVERY write when the callback throws', async () => {
    const user = await makeSellerUser();

    await expect(
      withTransaction(async (session) => {
        await SellerProfile.create(
          [
            {
              user: user._id,
              businessName: 'Doomed Traders',
              slug: 'doomed-traders',
              sellerType: 'SUPPLIER',
            },
          ],
          { session },
        );
        // Something fails after the first write — the classic half-applied case.
        throw new Error('downstream failure');
      }),
    ).rejects.toThrow('downstream failure');

    // The point of the whole exercise: nothing survived.
    expect(await SellerProfile.countDocuments({ user: user._id })).toBe(0);
  });

  it('rolls back a multi-collection write as one unit', async () => {
    const user = await makeSellerUser();
    const Counter = mongoose.connection.collection('test_counters');

    await expect(
      withTransaction(async (session) => {
        await SellerProfile.create(
          [
            {
              user: user._id,
              businessName: 'Two Collection Traders',
              slug: 'two-collection',
              sellerType: 'BRAND',
            },
          ],
          { session },
        );
        await Counter.insertOne({ marker: 'should-not-persist' }, { session });
        throw new Error('fail after both writes');
      }),
    ).rejects.toThrow();

    expect(await SellerProfile.countDocuments({ user: user._id })).toBe(0);
    expect(await Counter.countDocuments({ marker: 'should-not-persist' })).toBe(0);
  });

  it('returns the callback value to the caller', async () => {
    const result = await withTransaction(async () => 'the-value');
    expect(result).toBe('the-value');
  });

  it('surfaces a write that ignored the session as NOT rolled back', async () => {
    // Documents the failure mode the helper cannot protect against: a query
    // without { session } runs outside the transaction. This is why the
    // helper's docblock insists every call passes it.
    const { seller } = await makeSeller();

    await expect(
      withTransaction(async () => {
        await SellerProfile.updateOne(
          { _id: seller._id },
          { $set: { businessName: 'Escaped The Transaction' } },
          // deliberately no { session }
        );
        throw new Error('rollback requested');
      }),
    ).rejects.toThrow('rollback requested');

    const after = await SellerProfile.findById(seller._id);
    expect(after.businessName).toBe('Escaped The Transaction');
  });

  it('rejects a non-function callback', async () => {
    await expect(withTransaction('not a function')).rejects.toThrow(TypeError);
  });
});

describe('concurrent updates under transactions', () => {
  it('serialises competing writes without losing one', async () => {
    const { seller } = await makeSeller({ yearsInBusiness: 0 });

    // Ten concurrent increments; a lost update would leave this below 10.
    const bumps = Array.from({ length: 10 }, () =>
      withTransaction(async (session) =>
        SellerProfile.updateOne(
          { _id: seller._id },
          { $inc: { yearsInBusiness: 1 } },
          { session },
        ),
      ),
    );

    await Promise.all(bumps);

    const after = await SellerProfile.findById(seller._id);
    expect(after.yearsInBusiness).toBe(10);
  });
});
