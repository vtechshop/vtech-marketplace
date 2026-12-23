import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { assertTenantId } from '../../src/utils/tenant.js';
import rfqService from '../../src/services/rfq.service.js';
import quotationService from '../../src/services/quotation.service.js';
import spaceBookingService from '../../src/services/spaceBooking.service.js';

const id = () => new mongoose.Types.ObjectId();

describe('assertTenantId', () => {
  it('returns the seller id as a string, from an id, a string or a document', () => {
    const sellerId = id();
    expect(assertTenantId(sellerId)).toBe(String(sellerId));
    expect(assertTenantId(String(sellerId))).toBe(String(sellerId));
    expect(assertTenantId({ _id: sellerId })).toBe(String(sellerId));
  });

  it.each([undefined, null, '', 'not-an-id', {}, 0])(
    'refuses %p with a 403, never an unscoped read',
    (value) => {
      let thrown;
      try {
        assertTenantId(value, 'test.call');
      } catch (error) {
        thrown = error;
      }
      expect(thrown?.statusCode).toBe(403);
      expect(thrown.errors).toEqual([
        { field: 'seller', message: 'test.call was called without a seller id' },
      ]);
    },
  );
});

describe('seller-scoped lookups refuse a missing seller before querying', () => {
  const cases = [
    ['rfq.getForSeller', () => rfqService.getForSeller(id(), undefined)],
    ['rfq.listForSeller', () => rfqService.listForSeller(undefined)],
    ['quotation.getForSeller', () => quotationService.getForSeller(id(), null)],
    ['quotation.listForSeller', () => quotationService.listForSeller(null)],
    ['spaceBooking.getForSeller', () => spaceBookingService.getForSeller(id(), undefined)],
    ['spaceBooking.listForSeller', () => spaceBookingService.listForSeller(undefined)],
  ];

  it.each(cases)('%s', async (label, call) => {
    await expect(call()).rejects.toMatchObject({
      statusCode: 403,
      errors: [{ field: 'seller', message: `${label} was called without a seller id` }],
    });
  });
});
