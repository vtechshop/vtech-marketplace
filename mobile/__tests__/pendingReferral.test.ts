/**
 * ==========================================================================
 *  A REFERRAL WAITING TO BE CLAIMED
 * ==========================================================================
 *
 * The website holds a pending code for the life of a tab. The app writes it
 * down so it survives the phone ending the app mid-sign-up — for one day, and
 * no longer. These pin down the parts that went wrong before: a stale code
 * being claimed, an old entry's deletion erasing a new code, and a "forget"
 * removing a code that was not the one being forgotten.
 */
const mockStore = new Map<string, string>();
/** Lets a test hold a store call open, to interleave operations. */
const mockGate: { current: Promise<void> } = { current: Promise.resolve() };

jest.mock('expo-secure-store', () => ({
  getItemAsync: jest.fn(async (key: string) => {
    await mockGate.current;
    return mockStore.get(key) ?? null;
  }),
  setItemAsync: jest.fn(async (key: string, value: string) => {
    mockStore.set(key, value);
  }),
  deleteItemAsync: jest.fn(async (key: string) => {
    await mockGate.current;
    mockStore.delete(key);
  }),
}));

// eslint-disable-next-line import/first
import {
  PENDING_REFERRAL_TTL_MS,
  forgetPendingReferral,
  isPendingReferralFresh,
  readPendingReferral,
  rememberPendingReferral,
} from '../src/features/affiliate/pendingReferral';

const KEY = 'marketplace.pendingReferral';
const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;

beforeEach(() => {
  mockStore.clear();
  mockGate.current = Promise.resolve();
});

describe('how long a followed link stays claimable', () => {
  it('is one day', () => {
    expect(PENDING_REFERRAL_TTL_MS).toBe(24 * HOUR);
  });

  it.each([
    ['just followed', 0, true],
    ['an hour ago', HOUR, true],
    ['a minute short of a day', 24 * HOUR - 60_000, true],
    ['exactly a day ago', 24 * HOUR, false],
    ['days ago', 5 * 24 * HOUR, false],
    ['dated in the future by a changed clock', -HOUR, false],
  ])('%s -> claimable: %s', (_when, age, fresh) => {
    expect(isPendingReferralFresh({ code: 'ABCD1234', savedAt: NOW - age }, NOW)).toBe(fresh);
  });

  it('is never claimable without a well-formed code', () => {
    expect(isPendingReferralFresh(null, NOW)).toBe(false);
    expect(isPendingReferralFresh({ code: 'no', savedAt: NOW }, NOW)).toBe(false);
    expect(isPendingReferralFresh({ code: 'has space', savedAt: NOW }, NOW)).toBe(false);
  });
});

describe('what is written down', () => {
  it('is the code and when it arrived, and nothing else', async () => {
    await rememberPendingReferral('ABCD1234', NOW);
    expect(JSON.parse(mockStore.get(KEY) as string)).toEqual({ code: 'ABCD1234', savedAt: NOW });
    expect(await readPendingReferral(NOW + HOUR)).toEqual({ code: 'ABCD1234', savedAt: NOW });
  });

  it('a newer link replaces an older code', async () => {
    await rememberPendingReferral('OLDER111', NOW);
    await rememberPendingReferral('NEWER222', NOW + HOUR);
    expect((await readPendingReferral(NOW + HOUR))?.code).toBe('NEWER222');
  });

  it('a malformed code is not written at all', async () => {
    await rememberPendingReferral('not a code', NOW);
    expect(mockStore.has(KEY)).toBe(false);
  });
});

describe('a stale code', () => {
  it('is not handed back, and is deleted', async () => {
    await rememberPendingReferral('ABCD1234', NOW - 3 * 24 * HOUR);
    expect(await readPendingReferral(NOW)).toBeNull();
    expect(mockStore.has(KEY)).toBe(false);
  });

  it('unreadable contents are treated the same way', async () => {
    mockStore.set(KEY, '{not json');
    expect(await readPendingReferral(NOW)).toBeNull();
    expect(mockStore.has(KEY)).toBe(false);
  });

  /**
   * THE RACE THAT ERASED A FRESH CODE. On start the stored entry is read; if
   * it is stale it is deleted. A link arriving at the same moment writes its
   * own code. Unordered, the delete could land after the write. The read (and
   * its delete) is held open here while the new code is remembered: the new
   * code must still be there at the end.
   */
  it('being deleted cannot erase a code that arrives at the same moment', async () => {
    mockStore.set(KEY, JSON.stringify({ code: 'STALE999', savedAt: NOW - 3 * 24 * HOUR }));

    let open!: () => void;
    mockGate.current = new Promise<void>((resolve) => {
      open = resolve;
    });

    const reading = readPendingReferral(NOW); // will delete the stale entry…
    const remembering = rememberPendingReferral('FRESH123', NOW); // …while this arrives
    open();

    expect(await reading).toBeNull();
    await remembering;
    expect(JSON.parse(mockStore.get(KEY) as string)).toEqual({ code: 'FRESH123', savedAt: NOW });
  });
});

describe('forgetting', () => {
  it('removes the code that was claimed or refused', async () => {
    await rememberPendingReferral('ABCD1234', NOW);
    await forgetPendingReferral('ABCD1234');
    expect(mockStore.has(KEY)).toBe(false);
  });

  it('leaves a DIFFERENT code that has arrived since alone', async () => {
    await rememberPendingReferral('FIRST111', NOW);
    await rememberPendingReferral('SECOND22', NOW + HOUR);
    // The answer to the first claim comes back late.
    await forgetPendingReferral('FIRST111');
    expect((await readPendingReferral(NOW + HOUR))?.code).toBe('SECOND22');
  });
});
