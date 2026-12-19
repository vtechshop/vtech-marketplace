import { describe, it, expect } from 'vitest';
import { isIndianMobile, normaliseIndianMobile } from '../../src/utils/phone.js';

describe('Indian mobile number rule (utils/phone.js)', () => {
  it('normalises the common ways a number is typed to the bare 10 digits', () => {
    for (const typed of ['9876543210', '+91 98765 43210', '+919876543210', '919876543210', '98765-43210', '09876543210']) {
      expect(normaliseIndianMobile(typed), typed).toBe('9876543210');
    }
  });

  it('leaves a 10-digit number that starts with 91 alone', () => {
    expect(normaliseIndianMobile('9123456789')).toBe('9123456789');
    expect(isIndianMobile('9123456789')).toBe(true);
  });

  it('accepts exactly 10 digits starting with 6, 7, 8 or 9', () => {
    for (const ok of ['6000000000', '7123456789', '8123456789', '9876543210']) {
      expect(isIndianMobile(ok), ok).toBe(true);
    }
  });

  it('refuses fewer or more than 10 digits, letters, and numbers starting 0-5', () => {
    for (const bad of ['', '987654321', '98765432101', '98765abcde', '5876543210', '1234567890', '+1 555 123 4567']) {
      expect(isIndianMobile(bad), bad).toBe(false);
    }
  });
});
