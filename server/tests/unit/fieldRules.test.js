import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import * as rules from '../../src/modules/shared/fieldRules.js';
import { registerSchema, loginSchema, changePasswordSchema } from '../../src/modules/auth/auth.validation.js';
import { updateProfileSchema } from '../../src/modules/users/user.validation.js';
import { createAddressSchema, updateAddressSchema } from '../../src/modules/customer/addresses/address.validation.js';
import { registerSellerSchema, billingDetailsSchema } from '../../src/modules/vendor/vendor.validation.js';
import { registerAffiliateSchema } from '../../src/modules/affiliate/affiliate.validation.js';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..', '..');
const read = (file) => fs.readFileSync(path.join(repo, file), 'utf8');
const errorOf = (result) => result.error;

describe('the website and the app run the same rules as the server', () => {
  it.each(['client/src/lib/fieldRules.js', 'mobile/src/lib/fieldRules.js'])(
    '%s is byte-for-byte the server copy',
    (copy) => {
      expect(read(copy)).toBe(read('server/src/modules/shared/fieldRules.js'));
    },
  );
});

describe('mobile numbers', () => {
  it.each(['9876543210', '+91 98765 43210', '+91-98765-43210', ' 6000000000 '])('accepts %s as 10 digits', (input) => {
    const { value, error } = rules.checkIndianMobile(input);
    expect(error).toBeNull();
    expect(value).toMatch(/^[6-9][0-9]{9}$/);
  });

  it.each([
    ['98765432101', 'exactly 10 digits'], // 11 digits
    ['987654321', 'exactly 10 digits'], // 9 digits
    ['919876543210', 'exactly 10 digits'], // country code without +
    ['5876543210', 'starting with 6, 7, 8 or 9'],
    ['98765abc10', 'digits only'],
    ['+1 202 555 0123', '+91'],
    ['', 'required'],
  ])('refuses %s', (input, message) => {
    expect(errorOf(rules.checkIndianMobile(input))).toContain(message);
  });

  it('a business phone may be a landline with its STD code', () => {
    expect(rules.checkIndianPhone('0422 2345678')).toEqual({ value: '04222345678', error: null });
    expect(errorOf(rules.checkIndianPhone('42223'))).toBeTruthy();
  });
});

describe('email addresses', () => {
  it.each(['user@gmail.com', 'name.surname@company.co.in', 'a+tag@outlook.com', 'x@rediffmail.com'])('accepts %s', (input) => {
    expect(errorOf(rules.checkEmail(input))).toBeNull();
  });

  it('trims and lower-cases', () => {
    expect(rules.checkEmail('  User@Gmail.COM ').value).toBe('user@gmail.com');
  });

  it.each(['user@gmail.cpm', 'usergmail.com', 'user@', 'user@gmail', 'user@@gmail.com', 'user name@gmail.com', 'user@gmial.com', 'user@yahoo.con'])(
    'refuses %s',
    (input) => {
      expect(errorOf(rules.checkEmail(input))).toBeTruthy();
    },
  );

  it('suggests the address the person meant', () => {
    expect(errorOf(rules.checkEmail('user@gmail.cpm'))).toContain('user@gmail.com');
  });
});

describe('names', () => {
  it.each(['Arun', 'R. Kumar', "D'Souza", 'Mary-Ann', 'அருண் குமார்'])('accepts %s', (input) => {
    expect(errorOf(rules.checkPersonName(input))).toBeNull();
  });

  it.each(['Arun1', 'Arun@', '<b>Arun</b>', '...', 'A'])('refuses %s', (input) => {
    expect(errorOf(rules.checkPersonName(input))).toBeTruthy();
  });

  it('collapses extra spaces', () => {
    expect(rules.checkPersonName('  Arun    Kumar ').value).toBe('Arun Kumar');
  });

  it('a one-letter initial is a valid last name, not a first name', () => {
    expect(errorOf(rules.checkLastName('K'))).toBeNull();
    expect(errorOf(rules.checkFirstName('K'))).toBeTruthy();
  });
});

describe('passwords', () => {
  it('needs 8-64 characters with upper, lower and a digit', () => {
    expect(errorOf(rules.checkNewPassword('Password1'))).toBeNull();
    expect(errorOf(rules.checkNewPassword('password1'))).toContain('uppercase');
    expect(errorOf(rules.checkNewPassword('PASSWORD1'))).toContain('lowercase');
    expect(errorOf(rules.checkNewPassword('Password'))).toContain('number');
    expect(errorOf(rules.checkNewPassword('Pa1'))).toContain('at least 8');
    expect(errorOf(rules.checkNewPassword(`Aa1${'x'.repeat(62)}`))).toContain('at most 64');
  });

  it('is never trimmed or altered', () => {
    expect(rules.checkNewPassword('Pass word1').value).toBe('Pass word1');
  });

  it('the confirmation must match', () => {
    expect(rules.checkPasswordConfirmation('Password1', 'Password1')).toBeNull();
    expect(rules.checkPasswordConfirmation('Password1', 'Password2')).toContain('do not match');
  });
});

describe('tax identifiers', () => {
  // The operator's own published GSTIN: a real, valid number.
  const GSTIN = '33AARFV8415B1Z4';

  it('a GSTIN is checked down to its check character', () => {
    expect(rules.checkGstin(GSTIN.toLowerCase())).toEqual({ value: GSTIN, error: null });
    expect(errorOf(rules.checkGstin('33AARFV8415B1Z5'))).toContain('mistyped');
    expect(errorOf(rules.checkGstin('00AARFV8415B1Z4'))).toBeTruthy();
    expect(errorOf(rules.checkGstin('33AARFV8415B1Z'))).toBeTruthy();
  });

  it('the PAN inside a GSTIN must match the PAN given', () => {
    expect(rules.checkGstinMatchesPan(GSTIN, 'AARFV8415B')).toBeNull();
    expect(rules.checkGstinMatchesPan(GSTIN, 'ABCDE1234F')).toContain('does not belong');
  });

  it('a PAN is five letters, four digits, one letter', () => {
    expect(rules.checkPan(' abcde1234f ').value).toBe('ABCDE1234F');
    expect(errorOf(rules.checkPan('ABCDE12345'))).toBeTruthy();
  });
});

describe('places, links and codes', () => {
  it('PIN code', () => {
    expect(errorOf(rules.checkPincode('641001'))).toBeNull();
    expect(errorOf(rules.checkPincode('041001'))).toBeTruthy();
    expect(errorOf(rules.checkPincode('6410011'))).toBeTruthy();
  });

  it('city and state have no digits', () => {
    expect(errorOf(rules.checkCity('Coimbatore'))).toBeNull();
    expect(errorOf(rules.checkCity('Coimbatore 641001'))).toBeTruthy();
    expect(errorOf(rules.checkState('Tamil Nadu'))).toBeNull();
  });

  it('website is http(s) with a real host, never a script', () => {
    expect(errorOf(rules.checkWebsite('https://khirana.in/shop'))).toBeNull();
    for (const bad of ['javascript:alert(1)', 'data:text/html,x', 'example.com', 'http://localhost']) {
      expect(errorOf(rules.checkWebsite(bad))).toBeTruthy();
    }
  });

  it('referral code', () => {
    expect(rules.checkReferralCode('ab12cd').value).toBe('AB12CD');
    expect(errorOf(rules.checkReferralCode('AB-12'))).toBeTruthy();
    expect(errorOf(rules.checkReferralCode('ABC'))).toBeTruthy();
  });

  it('each field has its own limits, not one generic limit', () => {
    expect(rules.LIMITS.firstName.max).toBe(60);
    expect(rules.LIMITS.businessName.max).toBe(150);
    expect(rules.LIMITS.productDescription.max).toBe(20000);
    expect(errorOf(rules.checkBusinessName('x'.repeat(151)))).toContain('at most 150');
    expect(errorOf(rules.checkAddressLine('ab'))).toContain('at least 3');
    expect(errorOf(rules.checkProductName('x'.repeat(201)))).toContain('at most 200');
  });
});

describe('the request schemas use the rules', () => {
  const register = {
    firstName: 'Arun',
    lastName: 'K',
    email: 'Arun@Example.com',
    password: 'Password1',
  };

  it('registration saves the cleaned values', () => {
    const parsed = registerSchema.parse({ ...register, phone: '+91 98765 43210' });
    expect(parsed).toMatchObject({ email: 'arun@example.com', phone: '9876543210', role: 'CUSTOMER' });
  });

  it.each([
    [{ phone: '98765432101' }, 'phone'],
    [{ email: 'arun@gmail.cpm' }, 'email'],
    [{ firstName: 'Arun2' }, 'firstName'],
    [{ password: 'password1' }, 'password'],
  ])('registration refuses %o', (override, field) => {
    const result = registerSchema.safeParse({ ...register, ...override });
    expect(result.success).toBe(false);
    expect(result.error.issues[0].path).toEqual([field]);
  });

  it('signing in stays lenient, so older accounts are never locked out', () => {
    expect(loginSchema.safeParse({ email: 'old@company.con', password: 'x' }).success).toBe(true);
  });

  it('a new password must meet the rule; the current one need not', () => {
    expect(changePasswordSchema.safeParse({ currentPassword: 'old', newPassword: 'Password1' }).success).toBe(true);
    expect(changePasswordSchema.safeParse({ currentPassword: 'old', newPassword: 'password' }).success).toBe(false);
  });

  it('a profile update leaves absent fields alone and clears a blank phone', () => {
    expect(updateProfileSchema.parse({ phone: '' })).toEqual({ phone: null });
    expect(updateProfileSchema.parse({ firstName: 'Arun' })).toEqual({ firstName: 'Arun' });
  });

  it('an address is checked field by field and its phone is stored as 10 digits', () => {
    const address = createAddressSchema.parse({
      recipientName: 'Arun Kumar',
      recipientPhone: '+91 98765 43210',
      line1: '12, Gandhi Street',
      city: 'Coimbatore',
      state: 'Tamil Nadu',
      pincode: '641001',
    });
    expect(address.recipientPhone).toBe('9876543210');
    expect(updateAddressSchema.safeParse({ pincode: '64100' }).success).toBe(false);
    expect(updateAddressSchema.parse({ line2: '' })).toEqual({ line2: null });
  });

  it('seller details: blank optional fields are fine, typed ones are checked', () => {
    expect(registerSellerSchema.safeParse({ businessName: 'Sri Traders', sellerType: 'SUPPLIER', gstNumber: '' }).success).toBe(true);
    const bad = registerSellerSchema.safeParse({ businessName: 'Sri Traders', sellerType: 'SUPPLIER', gstNumber: '33AARFV8415B1Z5' });
    expect(bad.success).toBe(false);
    expect(bad.error.issues[0].path).toEqual(['gstNumber']);
  });

  it('billing details need a valid invoice email and phone', () => {
    const base = {
      legalBusinessName: 'Sri Traders',
      address: { line1: '12, Gandhi Street', city: 'Coimbatore', state: 'Tamil Nadu', pincode: '641001' },
      invoiceEmail: 'billing@sritraders.in',
      invoicePhone: '0422 2345678',
    };
    expect(billingDetailsSchema.safeParse(base).success).toBe(true);
    expect(billingDetailsSchema.safeParse({ ...base, invoicePhone: '12345' }).success).toBe(false);
  });

  it('an affiliate website must be http(s)', () => {
    expect(registerAffiliateSchema.safeParse({ displayName: 'Arun Deals', website: 'javascript:alert(1)' }).success).toBe(false);
    expect(registerAffiliateSchema.safeParse({ displayName: 'Arun Deals', website: '' }).success).toBe(true);
  });
});

describe('countries, states and postal codes', () => {
  it('lists India’s 28 states and 8 union territories, and only India', () => {
    expect(rules.INDIAN_STATES).toHaveLength(28);
    expect(rules.INDIAN_UNION_TERRITORIES).toHaveLength(8);
    expect(rules.COUNTRY_NAMES).toEqual(['India']);
    expect(rules.regionsFor('India')).toHaveLength(36);
    expect(rules.regionsFor('india')).toContain('Puducherry');
    expect(rules.regionsFor('France')).toEqual([]);
  });

  it('takes a state only from its country’s list, by its official name', () => {
    expect(rules.checkRegion('tamil  nadu', 'India')).toEqual({ value: 'Tamil Nadu', error: null });
    expect(rules.checkRegion('Jammu & Kashmir', 'India').value).toBe('Jammu and Kashmir');
    expect(rules.checkRegion('Orissa', 'India').value).toBe('Odisha');
    expect(rules.checkRegion('Pondicherry', 'India').value).toBe('Puducherry');
    expect(rules.checkRegion('Atlantis', 'India').error).toBe('Choose a state in India from the list');
    expect(rules.checkRegion('', 'India').error).toBe('State is required');
    expect(rules.checkRegion('Kerala', 'Narnia').error).toBe('Choose a country first');
  });

  it('takes a country only from the list', () => {
    expect(rules.checkCountry(' INDIA ')).toEqual({ value: 'India', error: null });
    expect(rules.checkCountry('Narnia').error).toBe('Choose a country from the list');
    expect(rules.checkCountry('').error).toBe('Country is required');
  });

  it('checks a postal code by the country’s rule (India: 6 digits)', () => {
    expect(rules.checkPostalCode('600001', 'India')).toEqual({ value: '600001', error: null });
    for (const bad of ['60001', '6000011', '60000a', '012345']) {
      expect(rules.checkPostalCode(bad, 'India').error, bad).toBe('Enter a valid 6-digit PIN code');
    }
    expect(rules.checkPostalCode('', 'India').error).toBe('PIN code is required');
  });

  it('says a short phone number is short, in the address’s words', () => {
    expect(rules.checkIndianMobile('987654321', { label: 'Phone number' }).error).toBe(
      'Phone number must be exactly 10 digits',
    );
    expect(rules.checkIndianMobile('98765432101', { label: 'Phone number' }).error).toBe(
      'Phone number must be exactly 10 digits',
    );
    expect(rules.checkIndianMobile('98765abcde', { label: 'Phone number' }).error).toBe(
      'Phone number can contain digits only',
    );
  });
});
