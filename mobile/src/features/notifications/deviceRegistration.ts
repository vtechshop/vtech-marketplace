import { Platform } from 'react-native';
import * as Device from 'expo-device';
import * as SecureStore from 'expo-secure-store';
import Constants from 'expo-constants';
import { api, getAccessToken } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { loadNotifications } from './notificationsModule';

/**
 * ==========================================================================
 *  THIS HANDSET'S PUSH REGISTRATION — THE PARTS THAT NEED NO SESSION
 * ==========================================================================
 *
 * These lived in `usePush.ts`, beside the hooks. The hooks read the session
 * through `useAuth`, and the session's sign-out calls `unregisterDevice` — so
 * `AuthProvider` imported `usePush`, which imported `AuthProvider`. Nothing
 * went wrong, because each only ever called the other from inside a function,
 * but a cycle is one top-level statement away from an undefined import.
 *
 * Nothing here knows who is signed in, so nothing here imports
 * `AuthProvider`. `AuthProvider` imports this; `usePush` imports both.
 *
 * ---------------------------------------------------------------------------
 * THE DEVICE LIFECYCLE (Security Fix 2)
 * ---------------------------------------------------------------------------
 * The server binds this handset's row to the sign-in that registered it, and
 * pushes to it only while that sign-in is live. The app's part:
 *
 *   - REGISTER on every sign-in, sign-up and launch, without opening any
 *     screen — so a phone that changes hands is moved to its new owner at
 *     once. Silent: only when permission was already granted.
 *   - REMEMBER the key the server returns: it names THIS handset.
 *   - SIGN-OUT removes that one key. Never the account's whole device list —
 *     the person's other phones are not signed out and keep receiving.
 *   - FORCED sign-out (session rejected, password changed) cannot call the
 *     server; it forgets the key locally. The server has already stopped
 *     pushing, because the sign-in the row is bound to is over.
 *
 * Registrations and removals run ONE AT A TIME, in the order asked. A slow
 * registration made as A must not land after B's and hand the phone back.
 */

const DEVICE_KEY = 'marketplace.pushDeviceKey';

/** The Expo project id, needed to mint a token. Public configuration. */
export function projectId(): string | undefined {
  return (
    (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId ??
    Constants.easConfig?.projectId
  );
}

/* --- one at a time ------------------------------------------------------ */

let queue: Promise<unknown> = Promise.resolve();

function inOrder<T>(task: () => Promise<T>): Promise<T> {
  const run = queue.then(task, task);
  queue = run.catch(() => undefined);
  return run;
}

/* --- the remembered key ------------------------------------------------- */

async function rememberKey(deviceKey: string | null): Promise<void> {
  try {
    if (deviceKey) {
      await SecureStore.setItemAsync(DEVICE_KEY, deviceKey, {
        keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
      });
    } else {
      await SecureStore.deleteItemAsync(DEVICE_KEY);
    }
  } catch {
    // Not fatal: the server's session binding stops pushes without it.
  }
}

async function recalledKey(): Promise<string | null> {
  try {
    return await SecureStore.getItemAsync(DEVICE_KEY);
  } catch {
    return null;
  }
}

/* --- register ----------------------------------------------------------- */

export type DeviceRegistrationResult =
  | { registered: true }
  | { registered: false; reason: 'UNSUPPORTED' | 'NO_DEVICE' | 'DENIED' | 'NO_PROJECT_ID' | 'SIGNED_OUT' | 'FAILED' };

/**
 * Register this handset for whoever is signed in NOW.
 *
 * Never prompts: asking for permission is a screen's job, at a moment where the
 * reason is obvious (`usePushRegistration`). Called by the session on every
 * sign-in and launch, and by that screen after the person says yes.
 *
 * Uses the access token current when it RUNS, not when it was asked for — and
 * runs after every earlier registration or removal — so the last account to
 * sign in is the one the handset ends up with.
 */
export function registerDevice(): Promise<DeviceRegistrationResult> {
  return inOrder(async (): Promise<DeviceRegistrationResult> => {
    const Notifications = loadNotifications();
    if (!Notifications) return { registered: false, reason: 'UNSUPPORTED' };
    if (!Device.isDevice) return { registered: false, reason: 'NO_DEVICE' };

    try {
      const permission = await Notifications.getPermissionsAsync();
      if (!permission.granted) return { registered: false, reason: 'DENIED' };

      const id = projectId();
      if (!id) return { registered: false, reason: 'NO_PROJECT_ID' };

      // Signed out while this waited its turn: there is nobody to register for.
      if (!getAccessToken()) return { registered: false, reason: 'SIGNED_OUT' };

      const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: id });

      const response = await api.post<{ device?: { deviceKey?: string } }>(
        ENDPOINTS.customer.notifications.devices,
        {
          token,
          platform: Platform.OS === 'ios' ? 'IOS' : 'ANDROID',
          appVersion: Constants.expoConfig?.version,
        },
      );

      await rememberKey(response.device?.deviceKey ?? null);
      return { registered: true };
    } catch {
      // Push is an enhancement. A failed registration must never surface as an
      // error the user has to dismiss.
      return { registered: false, reason: 'FAILED' };
    }
  });
}

/* --- sign-out ----------------------------------------------------------- */

/**
 * Stop pushing to THIS handset, as part of a normal sign-out.
 *
 * Removes the one device key this handset was given — never the account's
 * other devices. Called while the session is still valid enough to make the
 * call. Best effort: a failed call must not trap somebody in a session they
 * asked to leave, and the sign-out itself ends the sign-in this handset's row
 * is bound to, which stops the server pushing here regardless.
 */
export function unregisterDevice(): Promise<void> {
  return inOrder(async () => {
    const deviceKey = await recalledKey();
    await rememberKey(null);
    if (!deviceKey || !getAccessToken()) return;

    try {
      await api.delete(ENDPOINTS.customer.notifications.device(deviceKey));
    } catch {
      // Offline sign-out is still a sign-out on this device.
    }
  });
}

/**
 * The session ended without this app asking — rejected on refresh, or ended
 * by a password change. There is no session to make a call with; the server
 * already stopped pushing here when that sign-in ended. Forget the key.
 */
export function forgetDevice(): Promise<void> {
  return inOrder(() => rememberKey(null));
}

/**
 * Take the previous account's notifications off this handset: the ones in
 * the notification shade, and the badge count on the icon. Best effort.
 */
export async function clearDeliveredNotifications(): Promise<void> {
  const Notifications = loadNotifications();
  if (!Notifications) return;
  await Promise.allSettled([
    Notifications.dismissAllNotificationsAsync?.(),
    Notifications.setBadgeCountAsync?.(0),
  ]);
}
