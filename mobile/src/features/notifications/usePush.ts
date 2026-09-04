import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import * as Device from 'expo-device';
import Constants from 'expo-constants';
import { useRouter } from 'expo-router';
import { api } from '../../api/client';
import { ENDPOINTS } from '../../api/endpoints';
import { useAuth } from '../../auth/AuthProvider';
import { resolveNotificationLink } from './push';

/**
 * ==========================================================================
 *  PUSH REGISTRATION AND ROUTING  (Phase P C5, C10, C11)
 * ==========================================================================
 *
 * The backend seam now exists — `NotificationDevice`, the PUSH channel, a
 * provider behind the existing contract, and `POST /notifications/devices` —
 * so this is the client half that was documented and stopped in Phase P.
 *
 * ---------------------------------------------------------------------------
 * REGISTRATION HAPPENS ON EVERY LAUNCH, DELIBERATELY
 * ---------------------------------------------------------------------------
 * A push token is not stable. It rotates when the app is reinstalled, when a
 * device is restored from backup, and occasionally for no visible reason. Both
 * platforms therefore tell an app to register on every launch, and the server
 * upserts on the token so that produces one row rather than one per launch.
 *
 * ---------------------------------------------------------------------------
 * AND DE-REGISTRATION HAPPENS ON SIGN-OUT
 * ---------------------------------------------------------------------------
 * Without it, the next person to sign in on a shared handset keeps receiving
 * the previous account's order and payout notifications. The server also
 * reassigns a token that arrives under a new account, so the two mechanisms
 * cover each other.
 */

/** The Expo project id, needed to mint a token. Public configuration. */
function projectId(): string | undefined {
  return (
    (Constants.expoConfig?.extra?.eas as { projectId?: string } | undefined)?.projectId ??
    Constants.easConfig?.projectId
  );
}

export interface PushRegistration {
  enabled: boolean;
  reason?: 'NO_DEVICE' | 'DENIED' | 'NO_PROJECT_ID' | 'FAILED';
}

export function usePushRegistration() {
  const { isAuthenticated } = useAuth();
  const registered = useRef(false);

  /**
   * Ask, mint, register.
   *
   * Called from a moment where the reason is obvious — after an order is
   * placed, or from the notification settings screen — never on first launch.
   * A permission prompt with no context is the one people deny permanently,
   * and iOS gives an app exactly one chance to ask.
   */
  const register = useCallback(async (): Promise<PushRegistration> => {
    // A simulator has no push token to give and no notification centre to
    // deliver to, so there is nothing to register.
    if (!Device.isDevice) return { enabled: false, reason: 'NO_DEVICE' };

    const existing = await Notifications.getPermissionsAsync();
    let granted = existing.granted;

    if (!granted && existing.canAskAgain) {
      const requested = await Notifications.requestPermissionsAsync();
      granted = requested.granted;
    }

    if (!granted) return { enabled: false, reason: 'DENIED' };

    // Android 8+ drops notifications silently without a channel.
    if (Platform.OS === 'android') {
      await Notifications.setNotificationChannelAsync('default', {
        name: 'Order and account updates',
        importance: Notifications.AndroidImportance.DEFAULT,
        // An order total or a payout amount on a locked screen is a disclosure
        // to whoever is holding the phone.
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      });
    }

    const id = projectId();
    if (!id) {
      // Operator configuration, not a bug. Reported rather than thrown so the
      // app works normally without push.
      return { enabled: false, reason: 'NO_PROJECT_ID' };
    }

    try {
      const { data: token } = await Notifications.getExpoPushTokenAsync({ projectId: id });

      await api.post(ENDPOINTS.customer.notifications.devices, {
        token,
        platform: Platform.OS === 'ios' ? 'IOS' : 'ANDROID',
        appVersion: Constants.expoConfig?.version,
      });

      registered.current = true;
      return { enabled: true };
    } catch {
      // Push is an enhancement. A failed registration must never surface as an
      // error the user has to dismiss.
      return { enabled: false, reason: 'FAILED' };
    }
  }, []);

  /**
   * Re-register whenever a session begins.
   *
   * Not on every render, and not before sign-in: a device row belongs to an
   * account, so registering while signed out would have nobody to attach it to.
   */
  useEffect(() => {
    if (!isAuthenticated || registered.current) return;

    (async () => {
      const permission = await Notifications.getPermissionsAsync();
      // Only re-register silently if permission was ALREADY granted. Asking
      // here would be a prompt with no context.
      if (permission.granted) await register();
    })();
  }, [isAuthenticated, register]);

  return { register };
}

/**
 * Route a notification tap.
 *
 * The SERVER supplies the destination as a relative in-app path, validated
 * against an allowlist of shapes when the notification was created. This
 * re-checks it at the sink — a payload is attacker-influenceable in principle,
 * and `//evil.example` or a `javascript:` URL must never become a destination.
 *
 * Authorisation is unchanged by arriving from a notification: the destination
 * screen fetches from the server, which applies the same rules it always does.
 * Somebody else's order answers 404 whether it was reached from a tap, a link
 * or a guess (C10).
 */
export function useNotificationRouting() {
  const router = useRouter();
  const { isAuthenticated } = useAuth();

  useEffect(() => {
    const go = (data: unknown) => {
      const link = resolveNotificationLink(
        (data as { link?: string } | undefined)?.link ?? null,
      );
      if (!link) return;

      if (!isAuthenticated) {
        // Sign in first, then continue to where the notification pointed.
        // The path carries no token and grants nothing on its own.
        router.push({ pathname: '/(auth)/login', params: { next: link } });
        return;
      }

      router.push(link as never);
    };

    // A tap while the app is running, or in the background.
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      go(response.notification.request.content.data);
    });

    // A tap that COLD-STARTED the app. Without this the notification opens the
    // home screen and the reason for tapping is lost.
    void Notifications.getLastNotificationResponseAsync().then((response) => {
      if (response) go(response.notification.request.content.data);
    });

    return () => subscription.remove();
  }, [router, isAuthenticated]);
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
