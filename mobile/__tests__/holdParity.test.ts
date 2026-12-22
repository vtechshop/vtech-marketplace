/**
 * The app and the website say the SAME words about seller earnings on hold.
 *
 * `src/features/vendor/holdDisplay.ts` is the phone's copy of
 * `client/src/features/settlement/holdDisplay.js`: the reason labels, what a
 * held statement entry says, and the earnings screen's fixed sentences. This
 * reads the website's file and fails if any differs, so one cannot be changed
 * without the other.
 *
 * Dates: the website formats India time with `Intl` (`formatIndianDateTime`),
 * the phone by a fixed +05:30 offset (`istDateTime`), because not every phone
 * engine carries `Intl` time zones. Both are held to the same output here.
 */
import { HOLD_COPY, HOLD_ENTRY_TEXT, HOLD_REASON_LABELS, HOLD_REASONS } from '../src/features/vendor/holdDisplay';
import { istDateTime } from '../src/features/replacements/replacementDisplay';

/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs') as typeof import('fs');
const path = require('path') as typeof import('path');
/* eslint-enable @typescript-eslint/no-require-imports */

const WEB_FILE = path.join(__dirname, '..', '..', 'client', 'src', 'features', 'settlement', 'holdDisplay.js');
const web = fs.readFileSync(WEB_FILE, 'utf8');

/** `KEY: 'text'` pairs of one `export const NAME = Object.freeze({...})`. */
function frozenObject(name: string): Record<string, string> {
  const start = web.indexOf(`export const ${name} = Object.freeze({`);
  if (start < 0) throw new Error(`${name} not found in the website's holdDisplay.js`);
  const body = web.slice(start, web.indexOf('});', start));
  const pairs: Record<string, string> = {};
  for (const match of body.matchAll(/([A-Z_]+):\s*'((?:[^'\\]|\\.)*)'/g)) pairs[match[1]] = match[2];
  return pairs;
}

/** `export const NAME = Object.freeze(['A', 'B'])`. */
function frozenList(name: string): string[] {
  const match = new RegExp(`export const ${name} = Object\\.freeze\\(\\[([^\\]]*)\\]\\)`).exec(web);
  if (!match) throw new Error(`${name} not found in the website's holdDisplay.js`);
  return [...match[1].matchAll(/'([^']*)'/g)].map((item) => item[1]);
}

describe('earnings-on-hold wording: app = website', () => {
  it('reason labels', () => {
    expect(HOLD_REASON_LABELS).toEqual(frozenObject('HOLD_REASON_LABELS'));
  });

  it('reasons are listed in the same order', () => {
    expect([...HOLD_REASONS]).toEqual(frozenList('HOLD_REASONS'));
  });

  it('what a held statement entry says', () => {
    expect(HOLD_ENTRY_TEXT).toEqual(frozenObject('HOLD_ENTRY_TEXT'));
  });

  it('the earnings screen’s fixed sentences', () => {
    expect(HOLD_COPY).toEqual(frozenObject('HOLD_COPY'));
  });

  it('says "replacement window", never "return window"', () => {
    const everything = [HOLD_COPY, HOLD_ENTRY_TEXT, HOLD_REASON_LABELS].flatMap((group) => Object.values(group));
    expect(everything.some((text) => /return window/i.test(text))).toBe(false);
    expect(web).not.toMatch(/return window/i);
  });

  it.each([
    '2026-12-08T18:45:00.000Z', // 12:15 am the next day in India
    '2026-12-10T06:30:00.000Z', // noon
    '2026-12-31T20:00:00.000Z', // a new year in India, not yet in UTC
    '2027-03-28T01:30:00.000Z', // a European clock change: India has none
  ])('a date reads the same as the website’s Intl formatting: %s', (iso) => {
    const website = new Intl.DateTimeFormat('en-IN', {
      timeZone: 'Asia/Kolkata',
      day: 'numeric',
      month: 'short',
      year: 'numeric',
      hour: 'numeric',
      minute: '2-digit',
    }).format(new Date(iso));
    expect(istDateTime(iso)).toBe(website);
  });
});
