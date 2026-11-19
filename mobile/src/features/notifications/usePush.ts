import { useCallback, useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import * as Device from 'expo-device';
import { useRouter } from 'expo-router';
import { useAuth } from '../../auth/AuthProvider';
import { loadNotifications } from './notificationsModule';
import { projectId, registerDevice } from './deviceRegistration';
import { claimTap, holdTap, resolveTap, takeHeldTap, type TapPayload } from './notificationTaps';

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
 * AND DE-REGISTRATION OF THIS HANDSET ONLY HAPPENS ON SIGN-OUT
 * ---------------------------------------------------------------------------
 * Without it, the next person to sign in on a shared handset keeps receiving
 * the previous account's notifications. The server also binds each handset to
 * the sign-in that registered it, and reassigns a token that arrives under a
 * new account, so the mechanisms cover each other. Signing out on one phone
 * never touches the account's other phones. The lifecycle is described in
 * `deviceRegistration.ts`; registering on sign-in and launch is the session's
 * job (`AuthProvider`), not a screen's.
 */

export interface PushRegistration {
  enabled: boolean;
  reason?: 'NO_DEVICE' | 'DENIED' | 'NO_PROJECT_ID' | 'FAILED' | 'UNSUPPORTED';
}

/**
 * Turning push on, from a screen.
 *
 * Keeping the handset registered for whoever is signed in is the SESSION's
 * job (`AuthProvider` registers on every sign-in, sign-up and launch, silently,
 * when permission is already granted), so this hook no longer registers on its
 * own when a screen mounts. What is left is the part only a screen can do:
 * ask for permission, at a moment where the reason is obvious.
 */
export function usePushRegistration() {
  /**
   * Ask, mint, register.
   *
   * Called from a moment where the reason is obvious — after an order is
   * placed, or from the notification settings screen — never on first launch.
   * A permission prompt with no context is the one people deny permanently,
   * and iOS gives an app exactly one chance to ask.
   */
  const register = useCallback(async (): Promise<PushRegistration> => {
    // Android in Expo Go has no push to register for. See `notificationsModule`.
    const Notifications = loadNotifications();
    if (!Notifications) return { enabled: false, reason: 'UNSUPPORTED' };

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
        // Hidden on a locked screen. The server sends only generic words now,
        // but the channel stays private regardless.
        lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
      });
    }

    // Operator configuration, not a bug. Reported rather than thrown so the
    // app works normally without push.
    if (!projectId()) return { enabled: false, reason: 'NO_PROJECT_ID' };

    const result = await registerDevice();
    return result.registered ? { enabled: true } : { enabled: false, reason: 'FAILED' };
  }, []);

  return { register };
}

/**
 * Route a notification tap — once, and only for the account it belongs to.
 *
 * A push carries a notification id and nothing else. `notificationTaps` claims
 * each tap exactly once and asks the server, as whoever is signed in, where it
 * leads; the server answers only the notification's own recipient. See that
 * file for why.
 *
 * SUBSCRIBED ONCE. The listener and the cold-start read happen when the app
 * starts and never again — the old version re-read "the last response" every
 * time the signed-in state changed, which replayed the launch tap for whoever
 * signed in next.
 *
 * A tap that arrives while nobody is signed in (or while the session is still
 * being restored) WAITS. It is followed when somebody signs in, and the server
 * decides whether it is theirs.
 */
export function useNotificationRouting() {
  const router = useRouter();
  const { user, isRestoring } = useAuth();

  /** Who a tap would be followed for right now. Null while restoring. */
  const signedInAs = isRestoring ? null : (user?.id ?? null);
  const signedInRef = useRef<string | null>(signedInAs);
  const restoringRef = useRef(isRestoring);
  const routerRef = useRef(router);

  useEffect(() => {
    routerRef.current = router;
  }, [router]);

  const follow = useCallback(async (notificationId: string) => {
    const asUser = signedInRef.current;
    const outcome = await resolveTap(notificationId);
    // The account changed while the server was asked. Whatever it said was
    // said to somebody else.
    if (!asUser || signedInRef.current !== asUser) return;

    if (outcome.kind === 'open') routerRef.current.push(outcome.route as never);
    else if (outcome.kind === 'inbox') routerRef.current.push('/notifications' as never);
  }, []);

  const onTap = useCallback(
    (tap: TapPayload) => {
      const notificationId = claimTap(tap);
      if (!notificationId) return;

      if (signedInRef.current) {
        void follow(notificationId);
        return;
      }

      holdTap(notificationId);
      // Still restoring: the session may yet come back. Otherwise ask them to
      // sign in; the tap is followed after, if it is theirs. The sign-in screen
      // is given no destination — the server will supply it.
      if (!restoringRef.current) routerRef.current.push('/(auth)/login' as never);
    },
    [follow],
  );

  /* Somebody is signed in now: follow a tap that was waiting for them. */
  useEffect(() => {
    signedInRef.current = signedInAs;
    restoringRef.current = isRestoring;
    if (!signedInAs) return;

    const held = takeHeldTap();
    if (held) void follow(held);
  }, [signedInAs, isRestoring, follow]);

  /* Subscribe ONCE. */
  useEffect(() => {
    // No library, no taps to route. See `notificationsModule`.
    const Notifications = loadNotifications();
    if (!Notifications) return;

    const asTap = (response: {
      notification: { request: { identifier: string; content: { data?: unknown } } };
    }): TapPayload => ({
      identifier: response.notification.request.identifier,
      data: response.notification.request.content.data,
    });

    // A tap while the app is running, or in the background.
    const subscription = Notifications.addNotificationResponseReceivedListener((response) => {
      onTap(asTap(response));
    });

    // A tap that COLD-STARTED the app. Read once, then cleared, so it is not
    // there to be read again; the claim in `notificationTaps` is the backstop.
    const launched = Notifications.getLastNotificationResponse?.();
    if (launched) onTap(asTap(launched));
    Notifications.clearLastNotificationResponse?.();

    return () => subscription.remove();
  }, [onTap]);
}
