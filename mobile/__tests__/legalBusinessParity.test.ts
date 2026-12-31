/**
 * The app and the website publish the SAME business details.
 *
 * `src/features/legal/business.ts` is a copy of `client/src/config/business.js`
 * — who operates Khirana Mart, its address, GSTIN, support contacts, the refund
 * timeline and the Seller Terms figures. This reads the website's file and
 * fails if any value differs, so one cannot be changed without the other.
 * The Seller Terms version must also match the server's, which records it when
 * a seller accepts.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs') as typeof import('fs');
const path = require('path') as typeof import('path');
/* eslint-enable @typescript-eslint/no-require-imports */

import { BUSINESS, REFUND_TIMELINE, REPLACEMENT_WINDOW, SELLER_TERMS } from '../src/features/legal/business';
import { APP_NAME, OPERATOR_PHRASE, legal, whatsappUrl } from '../src/features/legal/config';
import { REFUND_POLICY_SECTIONS } from '../src/features/legal/content/refundPolicy';
import { CANCELLATION_SECTIONS } from '../src/features/legal/content/cancellationPolicy';
import { RETURN_REPLACEMENT_SECTIONS } from '../src/features/legal/content/returnReplacementPolicy';
import { SELLER_TERMS_SECTIONS } from '../src/features/legal/content/sellerTerms';
import { DELETION_MAILTO } from '../src/features/legal/content/accountDeletion';
import type { LegalSection } from '../src/features/legal/types';

const repo = path.join(__dirname, '..', '..');
const read = (file: string) => fs.readFileSync(path.join(repo, file), 'utf8');

/** `key: 'text'` and `key: 123` pairs of one `export const NAME = Object.freeze({...})`, comments ignored. */
function frozenObject(source: string, name: string): Record<string, string | number> {
  const start = source.indexOf(`export const ${name} = Object.freeze({`);
  expect(start).toBeGreaterThanOrEqual(0);
  const body = source.slice(start, source.indexOf('});', start)).replace(/\/\*[\s\S]*?\*\//g, '');
  const values: Record<string, string | number> = {};
  for (const match of body.matchAll(/(\w+):\s*(?:'((?:[^'\\]|\\.)*)'|(\d+))/g)) {
    values[match[1]] = match[2] !== undefined ? match[2] : Number(match[3]);
  }
  return values;
}

/** Every word of a page, links and bold runs included. */
const text = (sections: LegalSection[]) =>
  JSON.stringify(sections.map((section) => section.blocks));

describe('the published business details', () => {
  const web = read('client/src/config/business.js');

  it.each([
    ['BUSINESS', BUSINESS],
    ['SELLER_TERMS', SELLER_TERMS],
    ['REFUND_TIMELINE', REFUND_TIMELINE],
  ])('%s is the website’s, value for value', (name, app) => {
    const website = frozenObject(web, name);
    expect(Object.keys(website).length).toBeGreaterThan(1);
    expect({ ...app }).toEqual(website);
  });

  it('REPLACEMENT_WINDOW is the website’s, value for value', () => {
    const website = frozenObject(web, 'REPLACEMENT_WINDOW');
    expect(Object.keys(website)).toEqual(['requestCalendarDays']);
    expect({ ...REPLACEMENT_WINDOW }).toEqual(website);
  });

  it('each order policy has its own last-updated date, the website’s', () => {
    const website = frozenObject(web, 'BUSINESS');
    expect(legal.returnReplacementPolicyLastUpdated).toBe(website.returnReplacementPolicyLastUpdated);
    expect(legal.cancellationPolicyLastUpdated).toBe(website.cancellationPolicyLastUpdated);
    expect(legal.refundPolicyLastUpdated).toBe(website.refundPolicyLastUpdated);
  });

  it('the Seller Terms version is the one the server records', () => {
    expect(read('server/src/constants/sellerTerms.js')).toContain(`SELLER_TERMS_VERSION = '${SELLER_TERMS.version}'`);
  });

  it('names Khirana Mart as the brand and VTech as the operator, with the GSTIN', () => {
    expect(APP_NAME).toBe('Khirana Mart');
    expect(OPERATOR_PHRASE).toBe('VTech, which operates Khirana Mart');
    expect(legal.gstin).toBe('33AARFV8415B1Z4');
    expect(whatsappUrl).toBe('https://wa.me/919944556683');
  });
});

describe('the policies state the owner’s figures', () => {
  it('Refund policy: initiated within 2 business days, credited in 5–7', () => {
    expect(text(REFUND_POLICY_SECTIONS)).toContain('We initiate a refund within 2 business days');
    expect(text(REFUND_POLICY_SECTIONS)).toContain('usually credit it within 5–7 business days');
  });

  it('Return & Replacement policy: 7 calendar days from the recorded delivery, never automatic', () => {
    const page = text(RETURN_REPLACEMENT_SECTIONS);
    expect(page).toContain('"7 calendar days"');
    expect(page).toContain('The 7 days are counted from the delivery date the platform records');
    expect(page).toContain('Submitting a request does not by itself mean a replacement will be sent');
    expect(page).not.toMatch(/restocking fee|free returns|grievance officer/i);
  });

  it('Cancellation policy: no fee, and the refund timeline after a cancellation', () => {
    const page = text(CANCELLATION_SECTIONS);
    expect(page).toContain('The platform does not charge a cancellation fee.');
    expect(page).toContain('we initiate it within 2 business days of the cancellation');
    expect(page).toContain('banks usually credit it within 5–7 business days');
  });

  it('Seller Terms: a 0% product commission, the affiliate commission stated apart, and the Cashfree Easy Split flow with no hold', () => {
    expect(SELLER_TERMS.commissionPercent).toBe(0);
    expect(text(SELLER_TERMS_SECTIONS)).toContain('"0%"');
    expect(text(SELLER_TERMS_SECTIONS)).not.toContain('10%');
    expect(text(SELLER_TERMS_SECTIONS)).toContain('It is paid to the affiliate, not kept by the platform.');
    const terms = text(SELLER_TERMS_SECTIONS);
    expect(terms).toContain('Using Cashfree’s Easy Split service');
    expect(terms).toContain('the platform does not receive, hold or pay out the money for your product sales');
    expect(terms).toContain('plus the tax and the delivery charge for your part of the order');
    expect(terms).toContain('processing charges on the payments for your sales are borne by you');
    // The old hold-then-payout model is gone.
    expect(terms).not.toMatch(/payable|payout|on hold|held until|holding period/i);
  });

  it('the deletion request is written out to the support address', () => {
    expect(DELETION_MAILTO).toMatch(/^mailto:vtechshop\.customercare@gmail\.com\?subject=/);
    expect(decodeURIComponent(DELETION_MAILTO as string)).toContain('Please delete my Khirana Mart account.');
  });
});
