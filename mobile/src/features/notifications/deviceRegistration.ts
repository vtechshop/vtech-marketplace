import * as Device from 'expo-device';
import Constants from 'expo-constants';
import { api } from '../../api/client';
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
 */

/** The Expo project id, needed to mint a token. Public configuration. */
export function projectId(): string | undefined {
  return (
    (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId ??
    Constants.easConfig?.projectId
  );
}

/**
 * Stop pushing to this handset.
 *
 * Called from sign-out. Best effort: a failed call must not trap somebody in a
 * session they asked to leave, and the server reassigns the token anyway when
 * the next account registers it.
 */
export async function unregisterDevice(): Promise<void> {
  try {
    const Notifications = loadNotifications();
    if (!Notifications) return;

    const id = projectId();
    if (!id || !Device.isDevice) return;

    const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: id });

    // The server addresses devices by a non-reversible key, so the client asks
    // for its own list and removes the matching row rather than sending a token
    // in a URL.
    const devices = await api.get<{ devices: { deviceKey: string }[] }>(
      ENDPOINTS.customer.notifications.devices,
    );

    await Promise.all(
      (devices.devices ?? []).map((device) =>
        api.delete(ENDPOINTS.customer.notifications.device(device.deviceKey)).catch(() => {}),
      ),
    );

    void token;
  } catch {
    // Offline sign-out is still a sign-out on this device.
  }
}
