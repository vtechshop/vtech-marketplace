import Constants from 'expo-constants';

/**
 * The only place the mobile app reads its configuration.
 *
 * Everything here is PUBLIC by construction. An app bundle is a zip file that
 * anybody can download and unpack, so there is no such thing as a secret in a
 * mobile client — which is why the only value below is a URL, and why the
 * backend never trusts anything this app says about identity, price, stock,
 * ownership or payment state.
 *
 * Mirrors `client/src/config/env.js` in intent: one module reads the
 * environment, everything else imports typed values from it.
 */

type AppEnvironment = 'development' | 'staging' | 'production';

interface MobileConfig {
  readonly apiUrl: string;
  readonly apiPrefix: string;
  readonly appEnv: AppEnvironment;
  readonly isProduction: boolean;
  readonly isDevelopment: boolean;
}

const extra = (Constants.expoConfig?.extra ?? {}) as {
  apiUrl?: string;
  appEnv?: AppEnvironment;
};

const appEnv: AppEnvironment = extra.appEnv ?? 'development';

/**
 * `app.config.ts` already refused to BUILD a production app with a missing or
 * loopback URL. This is the runtime half of the same rule: a bundle that
 * somehow reached a device without one should say so loudly rather than issue
 * requests to `undefined/api/v1/...` and render an empty shop.
 */
if (!extra.apiUrl) {
  throw new Error(
    'apiUrl is missing from the Expo config. Set EXPO_PUBLIC_API_URL and rebuild.',
  );
}

export const env: MobileConfig = Object.freeze({
  apiUrl: extra.apiUrl.replace(/\/+$/, ''),
  // Matches the server's API_PREFIX + version. Changing it is a coordinated
  // change with the backend, not a client preference.
  apiPrefix: '/api/v1',
  appEnv,
  isProduction: appEnv === 'production',
  isDevelopment: appEnv === 'development',
});

/** Absolute URL for an API path. `path` is always prefix-relative. */
export function apiUrl(path: string): string {
  return `${env.apiUrl}${env.apiPrefix}${path.startsWith('/') ? path : `/${path}`}`;
}

export default env;
