/**
 * The app and the website say the SAME words about a replacement request.
 *
 * `src/features/replacements/replacementDisplay.ts` is the phone's copy of
 * `client/src/features/replacements/replacementDisplay.js`: the status and
 * reason labels, the button for each move, the server's refusal sentences and
 * the fixed messages. This reads the website's file and fails if any differs,
 * so one cannot be changed without the other. The status labels are also held
 * to the shared UI spec's list.
 */
import {
  ACTION_LABELS,
  NOT_ALLOWED_MESSAGES,
  REPLACEMENT_COPY,
  REPLACEMENT_REASON_LABELS,
  REPLACEMENT_STATUS_LABELS,
  REPLACEMENT_STATUSES,
  LIMITS,
} from '../src/features/replacements/replacementDisplay';

/* eslint-disable @typescript-eslint/no-require-imports */
const fs = require('fs') as typeof import('fs');
const path = require('path') as typeof import('path');
/* eslint-enable @typescript-eslint/no-require-imports */

const WEB_FILE = path.join(__dirname, '..', '..', 'client', 'src', 'features', 'replacements', 'replacementDisplay.js');
const web = fs.readFileSync(WEB_FILE, 'utf8');

/** `KEY: 'text'` pairs of one `export const NAME = Object.freeze({...})`. */
function frozenObject(name: string): Record<string, string | number> {
  const start = web.indexOf(`export const ${name} = Object.freeze({`);
  if (start < 0) throw new Error(`${name} not found in the website's replacementDisplay.js`);
  const body = web.slice(start, web.indexOf('});', start));
  const pairs: Record<string, string | number> = {};
  for (const match of body.matchAll(/([A-Z_]+):\s*(?:'((?:[^'\\]|\\.)*)'|(\d+))/g)) {
    pairs[match[1]] = match[2] !== undefined ? match[2] : Number(match[3]);
  }
  return pairs;
}

/** `export const NAME = 'text';`, possibly on the next line. */
function constant(name: string): string {
  const match = new RegExp(`export const ${name} =\\s*'((?:[^'\\\\]|\\\\.)*)'`).exec(web);
  if (!match) throw new Error(`${name} not found in the website's replacementDisplay.js`);
  return match[1];
}

describe('replacement wording: app = website', () => {
  it('status labels', () => {
    expect(REPLACEMENT_STATUS_LABELS).toEqual(frozenObject('STATUS_LABELS'));
  });

  it('status labels are the shared UI spec’s, in its order', () => {
    expect(REPLACEMENT_STATUSES.map((status) => REPLACEMENT_STATUS_LABELS[status])).toEqual([
      'Requested',
      'Under review',
      'Approved',
      'Rejected',
      'Pickup scheduled',
      'Replacement dispatched',
      'Completed',
    ]);
  });

  it('reason labels', () => {
    expect(REPLACEMENT_REASON_LABELS).toEqual(frozenObject('REASON_LABELS'));
  });

  it('action buttons', () => {
    expect(ACTION_LABELS).toEqual(frozenObject('ACTION_LABELS'));
  });

  it('the server’s refusal sentences', () => {
    expect(NOT_ALLOWED_MESSAGES).toEqual(frozenObject('NOT_ALLOWED_MESSAGES'));
  });

  it('success, photos-unavailable and concurrent-change messages', () => {
    expect(REPLACEMENT_COPY.success).toBe(constant('SUCCESS_MESSAGE'));
    expect(REPLACEMENT_COPY.photosUnavailable).toBe(constant('PHOTOS_UNAVAILABLE_MESSAGE'));
    expect(REPLACEMENT_COPY.concurrent).toBe(constant('CONCURRENT_CHANGE_MESSAGE'));
  });

  it('limits', () => {
    const webLimits = frozenObject('LIMITS');
    expect({
      descriptionMin: LIMITS.descriptionMin,
      descriptionMax: LIMITS.descriptionMax,
      noteMax: LIMITS.noteMax,
      adminNoteMin: LIMITS.adminNoteMin,
      rejectReasonMin: LIMITS.rejectReasonMin,
      rejectReasonMax: LIMITS.rejectReasonMax,
    }).toEqual({
      descriptionMin: webLimits.DESCRIPTION_MIN,
      descriptionMax: webLimits.DESCRIPTION_MAX,
      noteMax: webLimits.NOTE_MAX,
      adminNoteMin: webLimits.ADMIN_NOTE_MIN,
      rejectReasonMin: webLimits.REJECTION_REASON_MIN,
      rejectReasonMax: webLimits.REJECTION_REASON_MAX,
    });
  });
});
