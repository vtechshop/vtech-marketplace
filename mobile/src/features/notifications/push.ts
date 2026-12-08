import * as Device from 'expo-device';
import { Platform } from 'react-native';
import { loadNotifications } from './notificationsModule';

/**
 * ==========================================================================
 *  PUSH NOTIFICATIONS — THE CLIENT HALF ONLY  (Phase P12)
 * ==========================================================================
 *
 * ###########################################################################
 * #  REMOTE PUSH IS NOT WIRED, DELIBERATELY. THE BACKEND CANNOT SUPPORT IT  #
 * #  YET, AND THIS SUBTASK IS STOPPED RATHER THAN FAKED.                    #
 * ###########################################################################
 *
 * Phase P12 says to add push only if the existing backend can support it
 * SAFELY, and otherwise to document the exact seam required and stop. Phase P0
 * verified the backend rather than assuming, and found:
 *
 *   - `NOTIFICATION_CHANNEL` is `{ IN_APP, EMAIL }`. There is no PUSH channel.
 *   - There is no device-token model, no registration endpoint, and no
 *     provider adapter for a push transport.
 *   - `NotificationDelivery` has a lease/retry lifecycle built around EMAIL.
 *
 * So there is nowhere to send a device token and nothing on the server that
 * would ever deliver to it.
 *
 * ---------------------------------------------------------------------------
 * WHY NOT JUST ADD IT
 * ---------------------------------------------------------------------------
 * Because the shortcut is the dangerous part. Push done casually means one of:
 *
 *   - putting an FCM/APNs credential in the app bundle, which is a secret in a
 *     file anyone can unzip;
 *   - a device-registration endpoint with no ownership check, which lets one
 *     account point another account's notifications at its own device;
 *   - notification CONTENT assembled on the client, which would bypass the
 *     variable allowlist and HTML escaping that Phase L built specifically to
 *     stop a template injecting attacker-controlled text.
 *
 * None of those is worth having push a phase early.
 *
 * ---------------------------------------------------------------------------
 * THE EXACT SEAM REQUIRED  (for whoever picks this up)
 * ---------------------------------------------------------------------------
 * 1. MODEL — `DeviceToken`: { user, token, platform, appVersion, lastSeenAt,
 *    revokedAt }. Unique on `token`. A token can move between accounts when a
 *    phone is shared, so registration must REASSIGN rather than duplicate.
 *
 * 2. CHANNEL — add `PUSH` to `NOTIFICATION_CHANNEL`, and to the per-type
 *    `channels` allowlist in `constants/notifications.js`. It must obey the
 *    SAME criticality rules as email: `CRITICAL_CATEGORIES` stay
 *    non-suppressible, everything else is preference-gated.
 *
 * 3. DELIVERY — a provider under `services/notification/providers/` behind the
 *    existing contract, so `notificationDelivery.service.js` leases, retries
 *    and classifies a push exactly as it does an email. No second lifecycle.
 *
 * 4. ENDPOINTS — `POST /notifications/devices` and `DELETE
 *    /notifications/devices/:token`, guarded by the notification permission
 *    the audience already holds. The token is bound to `req.auth.userId`,
 *    never to a body-supplied user id.
 *
 * 5. SECRETS — the FCM/APNs credential lives in the server environment beside
 *    `EMAIL_API_KEY`. It never enters this bundle, and `productionSafety.js`
 *    should warn when push is enabled without it.
 *
 * 6. SIGN-OUT — revoke the device token, or the next person to sign in on that
 *    handset receives the previous user's notifications.
 *
 * ---------------------------------------------------------------------------
 * WHAT THIS FILE DOES DO
 * ---------------------------------------------------------------------------
 * The parts that are safe and useful without any of the above: ask for
 * permission at a sensible moment, configure how a notification behaves while
 * the app is open, and route a TAP to the right screen. When the seam lands,
 * `registerDeviceToken` is the only function that needs a body.
 */

/**
 * Foreground behaviour. A banner, because a silent notification is a bug report.
 *
 * Skipped where the library cannot be loaded (Android in Expo Go) — see
 * `notificationsModule`. Everywhere else this runs exactly as it always has.
 */
loadNotifications()?.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: false,
    shouldSetBadge: true,
  }),
});

export interface PushPermission {
  granted: boolean;
  canAskAgain: boolean;
}

/**
 * Ask for notification permission.
 *
 * Call this from a moment where the reason is obvious — after an order is
 * placed, not on first launch. A permission prompt with no context is the one
 * people deny permanently, and iOS gives you exactly one chance.
 */
export async function requestPushPermission(): Promise<PushPermission> {
  // A simulator has no push token to give and no notification centre to show.
  if (!Device.isDevice) return { granted: false, canAskAgain: false };

  const Notifications = loadNotifications();
  if (!Notifications) return { granted: false, canAskAgain: false };

  const existing = await Notifications.getPermissionsAsync();
  if (existing.granted) return { granted: true, canAskAgain: false };
  if (!existing.canAskAgain) return { granted: false, canAskAgain: false };

  const requested = await Notifications.requestPermissionsAsync();
  return { granted: requested.granted, canAskAgain: requested.canAskAgain ?? false };
}

/**
 * Android notification channel.
 *
 * Android 8+ requires one; without it notifications are silently dropped.
 * Harmless to call on iOS, where it is a no-op.
 */
export async function configureAndroidChannel(): Promise<void> {
  if (Platform.OS !== 'android') return;

  const Notifications = loadNotifications();
  if (!Notifications) return;

  await Notifications.setNotificationChannelAsync('default', {
    name: 'Order and account updates',
    importance: Notifications.AndroidImportance.DEFAULT,
    lockscreenVisibility: Notifications.AndroidNotificationVisibility.PRIVATE,
    // PRIVATE hides the content on a locked screen. An order total or a payout
    // amount on a lock screen is a disclosure to whoever is holding the phone.
  });
}

/**
 * NOT IMPLEMENTED. See the seam above.
 *
 * Left as an explicit, throwing stub rather than a silent no-op so that
 * anybody wiring push finds the requirement instead of a function that appears
 * to work and registers nothing.
 */
export async function registerDeviceToken(): Promise<never> {
  throw new Error(
    'Push registration requires a backend seam that does not exist yet. ' +
      'See the header of src/features/notifications/push.ts for the exact model, ' +
      'channel, provider and endpoints required.',
  );
}

/**
 * Where a tapped notification should go.
 *
 * The server already produces a safe relative link for every notification type
 * (`constants/notifications.js`), validated against an allowlist of shapes —
 * so the app follows it rather than parsing a type into a route of its own.
 *
 * Refuses anything that is not an in-app path. A notification payload is
 * attacker-influenceable in principle, and `//evil.example` or
 * `javascript:` must not become a destination (Phase P13, P19).
 */
export function resolveNotificationLink(link: string | null | undefined): string | null {
  if (typeof link !== 'string' || link.length === 0) return null;
  if (!link.startsWith('/')) return null;
  // `//host` is protocol-relative and would leave the app.
  if (link.includes('//')) return null;
  if (link.includes(':')) return null;
  return link;
}
