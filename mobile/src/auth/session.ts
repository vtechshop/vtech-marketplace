import * as SecureStore from 'expo-secure-store';

/**
 * ==========================================================================
 *  SESSION STORAGE  (Phase P4, P19)
 * ==========================================================================
 *
 * WHERE EACH TOKEN LIVES, AND WHY THEY DIFFER
 * -------------------------------------------
 *   ACCESS token   — IN MEMORY ONLY. Never written anywhere. It lives fifteen
 *                    minutes, so persisting it buys nothing and every place it
 *                    could be written is a place it could leak: a backup, a
 *                    crash report, a debugger attached to the app's sandbox.
 *
 *   REFRESH token  — expo-secure-store, which is the iOS Keychain and the
 *                    Android Keystore-backed encrypted store. Hardware-backed
 *                    where the device supports it, excluded from cloud backup,
 *                    and unreadable by another app.
 *
 * NOT AsyncStorage. AsyncStorage is an unencrypted SQLite file inside the app
 * sandbox: readable on a rooted or jailbroken device, and included in some
 * device backups. A 30-day credential does not belong there.
 *
 * NOT Redux/Zustand persistence, for the same reason — persistence middleware
 * writes wherever it was configured to, which is usually AsyncStorage.
 *
 * ---------------------------------------------------------------------------
 * WHY THE USER IS CACHED BUT NOT TRUSTED
 * ---------------------------------------------------------------------------
 * The last known profile is kept so the app can paint a signed-in shell on
 * launch instead of flashing the login screen. It is a RENDERING HINT and
 * nothing more: roles and permissions used for any decision come from the
 * server on every launch, because a role could have been revoked while the app
 * was closed. The server re-reads the user on every authenticated request
 * anyway (`middleware/authenticate.js`), so the client cannot widen its own
 * access by editing this cache.
 */

const REFRESH_TOKEN_KEY = 'marketplace.refreshToken';
const USER_HINT_KEY = 'marketplace.userHint';

/** The shape the server's `toPublicJSON()` returns. */
export interface SessionUser {
  id: string;
  firstName: string;
  lastName: string;
  fullName?: string;
  email: string;
  phone?: string | null;
  roles: string[];
  /** The ONE account type to show (`lib/accountType.ts`). Absent on a cached user or an older server. */
  accountType?: string;
  /** Holds both VENDOR and AFFILIATE — an administrator settles it. */
  roleConflict?: boolean;
  /** What the account may do, as the server works it out from its roles. */
  permissions?: string[];
  status: string;
  emailVerified?: boolean;
  createdAt?: string;
}

/**
 * SecureStore throws rather than returning null when the underlying keystore
 * is unavailable — a device with no passcode set, a corrupted entry, an
 * emulator in an odd state. Every failure mode here means the same thing to
 * the app: there is no session. Treating a read failure as "signed out" is the
 * safe direction; the alternative is an unhandled rejection on launch.
 */
async function readSecure(key: string): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(key);
  } catch {
    return null;
  }
}

async function writeSecure(key: string, value: string): Promise<boolean> {
  try {
    await SecureStore.setItemAsync(key, value, {
      // Available after the first unlock, so a notification-triggered refresh
      // works while the screen is off — but never on a device with no lock at
      // all, and never synced to another device.
      keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
    });
    return true;
  } catch {
    return false;
  }
}

async function deleteSecure(key: string): Promise<void> {
  try {
    await SecureStore.deleteItemAsync(key);
  } catch {
    // Already gone, or the store is unavailable. Either way there is nothing
    // left to remove and nothing useful to tell the user.
  }
}

export const sessionStore = {
  getRefreshToken: () => readSecure(REFRESH_TOKEN_KEY),

  setRefreshToken: (token: string) => writeSecure(REFRESH_TOKEN_KEY, token),

  async getUserHint(): Promise<SessionUser | null> {
    const raw = await readSecure(USER_HINT_KEY);
    if (!raw) return null;
    try {
      return JSON.parse(raw) as SessionUser;
    } catch {
      // A corrupted hint is not worth recovering; the server will supply the
      // real profile a moment later.
      return null;
    }
  },

  setUserHint: (user: SessionUser) => writeSecure(USER_HINT_KEY, JSON.stringify(user)),

  /**
   * Remove everything. Used on sign-out AND on account switch.
   *
   * Both keys go together, always. A refresh token left behind next to a
   * cleared profile is how the next person to open the app ends up signed in
   * as somebody else.
   */
  async clear(): Promise<void> {
    await Promise.all([deleteSecure(REFRESH_TOKEN_KEY), deleteSecure(USER_HINT_KEY)]);
  },
};

export default sessionStore;
