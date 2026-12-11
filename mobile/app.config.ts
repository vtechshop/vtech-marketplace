import type { ExpoConfig, ConfigContext } from 'expo/config';

/**
 * ==========================================================================
 *  EXPO CONFIGURATION  (Phase P23, P24)
 * ==========================================================================
 *
 * A FUNCTION rather than a static app.json, because three things have to vary
 * by environment and exactly one of them is dangerous to get wrong:
 *
 *   - the API the build talks to
 *   - the bundle identifier, so development and production can sit side by
 *     side on one device
 *   - the deep-link scheme, for the same reason
 *
 * ---------------------------------------------------------------------------
 * THE FAILURE THIS PREVENTS
 * ---------------------------------------------------------------------------
 * A production build that quietly points at `http://localhost:5000` or a
 * staging database. It is silent — the app builds, installs, opens, and shows
 * an empty catalogue or, far worse, a staging catalogue that looks real.
 *
 * So a production build with no `EXPO_PUBLIC_API_URL`, or one still pointing at
 * a loopback address, FAILS THE BUILD here rather than shipping. This is the
 * mobile counterpart of the server's productionSafety.js, and for the same
 * reason: config is only checkable at build time.
 *
 * ---------------------------------------------------------------------------
 * NOTHING SECRET IS READ HERE
 * ---------------------------------------------------------------------------
 * Everything in an Expo config is compiled into the app bundle and is readable
 * by anyone who downloads it. Only `EXPO_PUBLIC_*` values are consulted, and
 * the only one that exists is a URL. No JWT secret, no database URI, no
 * payment, payout, Cloudinary or email credential is referenced anywhere in
 * this project — see the secret scan in the Phase P report.
 */

type AppEnvironment = 'development' | 'staging' | 'production';

const APP_ENV = (process.env.EXPO_PUBLIC_APP_ENV ?? 'development') as AppEnvironment;

/**
 * Per-environment identity, so all three can coexist on one device.
 *
 * The names are plain letters and spaces, with no parentheses. That is a
 * PRECAUTION, not a fix, and the distinction is worth recording because the
 * first guess here was wrong.
 *
 * A configuration-time Gradle failure —
 *
 *   Failed to apply plugin 'com.facebook.react.rootproject'
 *     > java.io.IOException: The filename, directory name, or volume label
 *       syntax is incorrect
 *
 * — looked like it came from `Marketplace (Dev)`, because Expo copies `name`
 * into `rootProject.name` in `settings.gradle` and the React Native plugin
 * builds paths from it. Renaming did NOT clear it. `--stacktrace` put the
 * throw in `SdkLocator.validateSdkPath`: the real cause was a `local.properties`
 * written with single backslashes, which a Java `.properties` file reads as
 * escape sequences. Forward slashes fixed it.
 *
 * The plain names were kept because a root project name does reach the
 * filesystem and there is no reason to spend the risk. But it was not the bug,
 * and anyone reading this should not be misled into thinking it was.
 */
const VARIANTS: Record<AppEnvironment, { identifier: string; name: string; scheme: string }> = {
  development: { identifier: 'com.marketplace.app.dev', name: 'Khirana Mart Dev', scheme: 'marketplace-dev' },
  staging: { identifier: 'com.marketplace.app.staging', name: 'Khirana Mart Staging', scheme: 'marketplace-staging' },
  /**
   * The Google Play app. Its package name is PERMANENT: Play never lets an app
   * change it after the first upload. Chosen by the owner on 11 December 2026,
   * before that first upload. Development and staging keep their old ids, so
   * the builds already installed on phones are not orphaned.
   */
  production: { identifier: 'com.vtech.khiranamart', name: 'Khirana Mart', scheme: 'marketplace' },
};

/**
 * The EAS project this app builds under (@ruddy_rx/marketplace).
 *
 * Not a secret — it names a project, it grants nothing. `EAS_PROJECT_ID` still
 * wins when set, so a fork or a second account can build without editing this
 * file.
 */
const EAS_PROJECT_ID = '2f53a9ba-bc98-4dbe-8908-df1e3ec8762e';

const LOCAL_ADDRESS = /localhost|127\.0\.0\.1|10\.0\.2\.2|0\.0\.0\.0|192\.168\./;

function resolveApiUrl(): string {
  const url = process.env.EXPO_PUBLIC_API_URL?.trim();

  /**
   * Staging (the `preview` EAS profile) is held to the same rule as production.
   *
   * A preview APK is installed on a real phone and handed to real people. It
   * cannot reach 10.0.2.2 — that address only means "the host machine" inside
   * the Android emulator — so falling back to it produces an app that installs,
   * opens and shows nothing. Failing the build is the only honest outcome.
   * Local development is deliberately untouched.
   */
  if (APP_ENV === 'production' || APP_ENV === 'staging') {
    const label = APP_ENV === 'production' ? 'a production' : 'a staging/preview';
    if (!url) {
      throw new Error(
        `EXPO_PUBLIC_API_URL is required for ${label} build. ` +
          'An app with no API URL installs and opens and shows nothing, ' +
          'which is discovered by users rather than by CI.',
      );
    }
    if (!url.startsWith('https://')) {
      throw new Error(
        `EXPO_PUBLIC_API_URL must be https:// for ${label} build. ` +
          'The access token travels on every request.',
      );
    }
    if (LOCAL_ADDRESS.test(url)) {
      throw new Error(
        `EXPO_PUBLIC_API_URL points at a local address in ${label} build. ` +
          'This is the development default and must be overridden.',
      );
    }
    return url;
  }

  // 10.0.2.2 is the host machine as seen from the Android emulator; localhost
  // inside the emulator is the emulator itself.
  return url ?? 'http://10.0.2.2:5000';
}

export default ({ config }: ConfigContext): ExpoConfig => {
  const variant = VARIANTS[APP_ENV];
  const identifier = variant.identifier;

  return {
    ...config,
    name: variant.name,
    slug: 'marketplace',
    version: '1.0.0',
    orientation: 'portrait',
    scheme: variant.scheme,
    userInterfaceStyle: 'automatic',
    icon: './assets/icon.png',
    // The new architecture is the default and no longer configurable in SDK 57.

    // Read at runtime through `expo-constants`. Public by definition.
    extra: {
      apiUrl: resolveApiUrl(),
      appEnv: APP_ENV,
      router: {},
      eas: {
        // The environment override first, then the project created for this
        // repository (see EAS_PROJECT_ID above).
        projectId: process.env.EAS_PROJECT_ID || EAS_PROJECT_ID,
      },
    },

    ios: {
      bundleIdentifier: identifier,
      buildNumber: '1',
      supportsTablet: true,
      // Universal links. The apple-app-site-association file is served by the
      // operator's web domain; see docs/MOBILE.md.
      associatedDomains: process.env.EXPO_PUBLIC_WEB_DOMAIN
        ? [`applinks:${process.env.EXPO_PUBLIC_WEB_DOMAIN}`]
        : undefined,
      infoPlist: {
        // Every string a user is shown when a permission is requested. iOS
        // rejects a build that requests a permission without one.
        NSPhotoLibraryUsageDescription:
          'Choose photos of your products to upload to your store listing.',
        NSCameraUsageDescription: 'Take a photo of your product to upload to your store listing.',
        // The app talks only to its own HTTPS API. No ATS exception is
        // requested, so a plain-HTTP endpoint cannot be reached from a
        // release build even by mistake.
        NSAppTransportSecurity: { NSAllowsArbitraryLoads: false },
        // UPI apps Razorpay Checkout may hand the payment to. iOS hides an
        // installed app from `canOpenURL` unless its scheme is declared here.
        LSApplicationQueriesSchemes: ['tez', 'phonepe', 'paytmmp'],
      },
    },

    android: {
      package: identifier,
      versionCode: 1,
      adaptiveIcon: {
        foregroundImage: './assets/android-icon-foreground.png',
        backgroundImage: './assets/android-icon-background.png',
        monochromeImage: './assets/android-icon-monochrome.png',
        backgroundColor: '#0F172A',
      },
      // Only what the app actually uses. INTERNET is implicit.
      permissions: ['android.permission.POST_NOTIFICATIONS'],
      /**
       * Permissions a DEPENDENCY declares that this app never exercises.
       *
       * Manifest merging is transitive: expo-image-picker and the camera
       * modules behind it pull in RECORD_AUDIO and CAMERA whether or not the
       * app ever records or photographs anything. This app only PICKS an
       * existing image from the library.
       *
       * Left alone, a shopping app would ship asking for the microphone. Play
       * Console flags that for justification, reviewers reject it, and users
       * who read the permission list are right to be suspicious. Blocking them
       * is not cosmetic — an unused permission is still a permission the app
       * could be made to use by a later dependency update nobody audited.
       */
      blockedPermissions: [
        'android.permission.RECORD_AUDIO',
        'android.permission.CAMERA',
        // React Native declares this for its development overlay. The debug
        // manifest adds it back for dev builds, so blocking it here removes it
        // from RELEASE only — where "Display over other apps" is a permission
        // Play Console flags and this app has no use for.
        'android.permission.SYSTEM_ALERT_WINDOW',
      ],
      // App Links. `autoVerify` makes Android check assetlinks.json on the
      // domain, which is what stops another app claiming these URLs.
      intentFilters: process.env.EXPO_PUBLIC_WEB_DOMAIN
        ? [
            {
              action: 'VIEW',
              autoVerify: true,
              data: [{ scheme: 'https', host: process.env.EXPO_PUBLIC_WEB_DOMAIN }],
              category: ['BROWSABLE', 'DEFAULT'],
            },
          ]
        : undefined,
    },

    plugins: [
      'expo-router',
      'expo-secure-store',
      [
        // SDK 54+ configures the launch screen through this plugin rather than
        // a top-level `splash` key.
        'expo-splash-screen',
        {
          image: './assets/splash-icon.png',
          resizeMode: 'contain',
          backgroundColor: '#0F172A',
        },
      ],
      [
        'expo-image-picker',
        {
          photosPermission: 'Choose photos of your products to upload to your store listing.',
          cameraPermission: 'Take a photo of your product to upload to your store listing.',
        },
      ],
      [
        'expo-notifications',
        {
          icon: './assets/notification-icon.png',
          color: '#0F172A',
        },
      ],
      // react-native-razorpay's Android SDK asks for com.razorpay:standard-core
      // at a floating `LATEST` version; this pins it. See the plugin's header.
      './plugins/withRazorpayStandardCorePin',
      // Local Gradle release signing with the operator's staging keystore.
      // STAGING ONLY: the production package must never carry the staging key,
      // and development builds are signed with the debug key as before.
      ...(APP_ENV === 'staging' ? ['./plugins/withStagingReleaseSigning'] : []),
      // Local Gradle release signing with the operator's Google Play UPLOAD key.
      // PRODUCTION ONLY: refuses any package but com.vtech.khiranamart.
      ...(APP_ENV === 'production' ? ['./plugins/withPlayUploadSigning'] : []),
    ],

    experiments: { typedRoutes: true },
  };
};
