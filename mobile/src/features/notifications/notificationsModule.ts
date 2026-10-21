import { Platform } from 'react-native';
import { isRunningInExpoGo } from 'expo';

/**
 * ==========================================================================
 *  THE ONE WAY IN TO `expo-notifications`
 * ==========================================================================
 *
 * `expo-notifications` cannot be IMPORTED on Android inside Expo Go. Not
 * "cannot be used": loading its entry file registers a push-token listener as a
 * side effect, and since SDK 53 that registration throws there, because Expo Go
 * no longer carries Android remote push. A static `import` at the top of a file
 * therefore throws while the module graph is still being evaluated — before the
 * root layout has run, so the app never renders at all.
 *
 * So nothing in the app imports the library directly. It is asked for here, and
 * loaded only where it can load:
 *
 *   Android in Expo Go          -> `null`. Push is off; the caller does nothing.
 *   everywhere else             -> the library itself, exactly as before.
 *                                  A development build, a production build and
 *                                  iOS (Expo Go included, where it only warns)
 *                                  are all "everywhere else".
 *
 * `require` rather than `import`, deliberately: it is the only form that is
 * evaluated when this function is CALLED instead of when this file is loaded.
 */

type NotificationsModule = typeof import('expo-notifications');

let loaded: NotificationsModule | null = null;

/** Whether this is the one environment the library cannot be loaded in. */
export function isPushUnavailableHere(): boolean {
  return Platform.OS === 'android' && isRunningInExpoGo();
}

/** `expo-notifications`, or `null` where loading it would crash the app. */
export function loadNotifications(): NotificationsModule | null {
  if (isPushUnavailableHere()) return null;

  if (!loaded) {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    loaded = require('expo-notifications') as NotificationsModule;
  }

  return loaded;
}
