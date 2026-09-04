import * as SecureStore from 'expo-secure-store';
import { sessionStore } from '../src/auth/session';

/**
 * ==========================================================================
 *  SECURE SESSION STORAGE  (Phase P4, P19, P21)
 * ==========================================================================
 *
 * The refresh token is a 30-day credential. These specs pin WHERE it goes and
 * what happens when the platform will not cooperate, because both are silent
 * failures otherwise: a token written to the wrong place still works, and a
 * token that failed to write only reveals itself on the next launch.
 */

const store = (SecureStore as unknown as { __store: Map<string, string> }).__store;

beforeEach(() => {
  store.clear();
  jest.clearAllMocks();
});

describe('the refresh token lives in secure storage', () => {
  it('writes to SecureStore, not to any general-purpose store', async () => {
    await sessionStore.setRefreshToken('a-refresh-token');

    expect(SecureStore.setItemAsync).toHaveBeenCalledWith(
      'marketplace.refreshToken',
      'a-refresh-token',
      expect.objectContaining({
        // Never synced to another device, never available before first unlock.
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      }),
    );
  });

  it('reads back what it stored', async () => {
    await sessionStore.setRefreshToken('a-refresh-token');
    expect(await sessionStore.getRefreshToken()).toBe('a-refresh-token');
  });

  it('reports a write that the platform refused', async () => {
    // A device with no passcode, or a keystore in a bad state. The caller has
    // to know, because a session that cannot survive a restart is not a
    // session — AuthProvider refuses to claim the user is signed in.
    (SecureStore.setItemAsync as jest.Mock).mockRejectedValueOnce(new Error('keystore locked'));

    expect(await sessionStore.setRefreshToken('a-refresh-token')).toBe(false);
  });

  it('treats an unreadable store as "no session" rather than throwing', async () => {
    (SecureStore.getItemAsync as jest.Mock).mockRejectedValueOnce(new Error('unavailable'));

    // The alternative is an unhandled rejection on launch, which crashes the
    // app before it can show a login screen.
    expect(await sessionStore.getRefreshToken()).toBeNull();
  });
});

describe('the cached profile is a hint, never a credential', () => {
  it('round-trips the user', async () => {
    const user = {
      id: 'u1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.test',
      roles: ['CUSTOMER'],
      status: 'ACTIVE',
    };

    await sessionStore.setUserHint(user);
    expect(await sessionStore.getUserHint()).toEqual(user);
  });

  it('survives a corrupted hint without throwing', async () => {
    store.set('marketplace.userHint', '{not valid json');
    expect(await sessionStore.getUserHint()).toBeNull();
  });
});

describe('clearing', () => {
  it('removes the token AND the profile together', async () => {
    await sessionStore.setRefreshToken('a-refresh-token');
    await sessionStore.setUserHint({
      id: 'u1',
      firstName: 'Ada',
      lastName: 'Lovelace',
      email: 'ada@example.test',
      roles: ['CUSTOMER'],
      status: 'ACTIVE',
    });

    await sessionStore.clear();

    // A token left beside a cleared profile is how the next person to open the
    // app ends up signed in as somebody else.
    expect(await sessionStore.getRefreshToken()).toBeNull();
    expect(await sessionStore.getUserHint()).toBeNull();
  });

  it('is safe when there is nothing to clear', async () => {
    await expect(sessionStore.clear()).resolves.toBeUndefined();
  });
});
