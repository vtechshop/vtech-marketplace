import { describe, it, expect } from 'vitest';
import { findContactDetails, scrubContactDetails, CONTACT_KIND } from '../../src/utils/contactDetails.js';

/**
 * Security Fix 5 — the email and Indian-mobile patterns shared by the B2B
 * negotiation check and telemetry scrubbing. Both directions are pinned:
 * obvious contact details are found, ordinary product text is left alone.
 */

describe('findContactDetails — obvious contact details are found', () => {
  it.each([
    ['Call me on 9876543210', '9876543210'],
    ['+91 98765 43210 please', '+91 98765 43210'],
    ['+91-9876543210', '+91-9876543210'],
    ['+919876543210', '+919876543210'],
    ['919876543210', '919876543210'],
    ['0091 9876543210', '0091 9876543210'],
    ['09876543210', '09876543210'],
    ['98765-43210.', '98765-43210'],
    ['reach 987 654 3210 any time', '987 654 3210'],
    ['reach 9876 543 210 any time', '9876 543 210'],
    ['(9876543210)', '9876543210'],
  ])('phone in %j', (text, match) => {
    expect(findContactDetails(text)).toEqual([{ kind: CONTACT_KIND.PHONE, match }]);
  });

  it.each([
    ['write to ravi.k@acme.co.in', 'ravi.k@acme.co.in'],
    ['Email: PROCUREMENT+rfq@Example.COM.', 'PROCUREMENT+rfq@Example.COM'],
    ['9876543210@upi.example', '9876543210@upi.example'],
  ])('email in %j', (text, match) => {
    // An email whose local part is a phone number is reported once, as an email.
    expect(findContactDetails(text)).toEqual([{ kind: CONTACT_KIND.EMAIL, match }]);
  });

  it('reports several, in order', () => {
    expect(findContactDetails('a@b.example or 9876543210')).toEqual([
      { kind: CONTACT_KIND.EMAIL, match: 'a@b.example' },
      { kind: CONTACT_KIND.PHONE, match: '9876543210' },
    ]);
  });
});

describe('findContactDetails — product specifications are left alone', () => {
  it.each([
    'SKU-9876543210',
    'PN9876543210A',
    'part 9876543210-B',
    'part/9876543210',
    'drawing 9876543210_rev2',
    '6205-2RS deep groove bearing, IS 2062 grade E250',
    '5000 units, MOQ 1200, lead time 21 days',
    'GSTIN 27AAPFU0939F1ZV, pincode 411001',
    'HSN 84821011',
    'sizes 6000 7000 8000 9000',
    'price 9876543210.50',
    'model 7000123456mm',
    '12345 67890',
    '5876543210',
    'batch 98765432101',
    'Hindustan Ashok Leyland compatible, ISO 9001:2015',
    '3.2mm MS sheet, 1250 x 2500, 2.5 tonnes',
    'Incoterms FOB Mumbai, payment 30% advance, 70% against BL',
    'user@ without a domain, @handle',
  ])('%j', (text) => {
    expect(findContactDetails(text)).toEqual([]);
  });

  it('ignores non-strings and empty text', () => {
    expect(findContactDetails(undefined)).toEqual([]);
    expect(findContactDetails(null)).toEqual([]);
    expect(findContactDetails(9876543210)).toEqual([]);
    expect(findContactDetails('')).toEqual([]);
  });
});

describe('scrubContactDetails', () => {
  it('blanks emails and mobiles and keeps the rest', () => {
    expect(scrubContactDetails('dup key: { email: "a.b@c.example" } for +91 98765 43210, SKU-9876543210')).toBe(
      'dup key: { email: "[redacted-email]" } for [redacted-phone], SKU-9876543210',
    );
  });
});
