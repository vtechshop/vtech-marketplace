/**
 * The app validates exactly as the server and the website do.
 *
 * `src/lib/fieldRules.js` is a byte-for-byte copy of
 * `server/src/modules/shared/fieldRules.js` (and of `client/src/lib/fieldRules.js`).
 * This fails if the copies drift, and runs the app's copy through the cases the
 * requirements name, under the same transform the app is bundled with.
 */
/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs') as typeof import('fs');
const path = require('path') as typeof import('path');
/* eslint-enable @typescript-eslint/no-require-imports */

import {
  checkEmail,
  checkFirstName,
  checkGstin,
  checkIndianMobile,
  checkNewPassword,
  checkPasswordConfirmation,
  checkPincode,
} from '../src/lib/fieldRules';
import { validateForm } from '../src/lib/validateForm';

const repo = path.join(__dirname, '..', '..');
const read = (file: string) => fs.readFileSync(path.join(repo, file), 'utf8');

describe('the shared field rules', () => {
  it.each(['mobile/src/lib/fieldRules.js', 'client/src/lib/fieldRules.js'])('%s is the server copy, byte for byte', (copy) => {
    expect(read(copy)).toBe(read('server/src/modules/shared/fieldRules.js'));
  });

  it('a mobile number is exactly 10 digits', () => {
    expect(checkIndianMobile('+91 98765 43210')).toEqual({ value: '9876543210', error: null });
    expect(checkIndianMobile('98765432101').error).toBe('Mobile number must be exactly 10 digits');
    expect(checkIndianMobile('98765abc10').error).toBeTruthy();
  });

  it.each(['user@gmail.cpm', 'usergmail.com', 'user@', 'user@gmail'])('refuses the email %s', (email) => {
    expect(checkEmail(email).error).toBeTruthy();
  });

  it('accepts any real provider', () => {
    expect(checkEmail('name@company.co.in').error).toBeNull();
  });

  it('names, passwords, PIN codes and GSTINs', () => {
    expect(checkFirstName('அருண்').error).toBeNull();
    expect(checkFirstName('Arun9').error).toBeTruthy();
    expect(checkNewPassword('Password1').error).toBeNull();
    expect(checkNewPassword('password1').error).toBeTruthy();
    expect(checkPasswordConfirmation('Password1', 'Password2')).toBe('The passwords do not match');
    expect(checkPincode('641001').error).toBeNull();
    expect(checkGstin('33AARFV8415B1Z4').error).toBeNull();
    expect(checkGstin('33AARFV8415B1Z5').error).toBeTruthy();
  });

  it('validateForm collects every problem and the cleaned values', () => {
    const result = validateForm({
      email: checkEmail(' A@B.CO '),
      phone: checkIndianMobile('123'),
      confirm: checkPasswordConfirmation('a', 'a'),
    });
    expect(result.ok).toBe(false);
    expect(result.values).toEqual({ email: 'a@b.co' });
    expect(Object.keys(result.errors)).toEqual(['phone']);
  });
});
