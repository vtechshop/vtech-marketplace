/**
 * ==========================================================================
 *  PIN com.razorpay:standard-core  (Razorpay Android SDK)
 * ==========================================================================
 *
 * WHY THIS EXISTS
 * ---------------
 * react-native-razorpay 3.0.0 depends on `com.razorpay:checkout:1.6.41`, and
 * that artifact's POM declares its own core as
 *
 *     com.razorpay:standard-core:LATEST
 *
 * `LATEST` is a floating version: Gradle resolves it against Maven Central at
 * build time. Two builds of the SAME commit can therefore ship different
 * payment code, and a Razorpay release nobody here has reviewed or tested
 * would reach the checkout of the next build silently. For the code that
 * takes buyers' money that is not acceptable.
 *
 * 1.7.22 is the version `LATEST` resolved to when the SDK was proven to
 * compile and link with Expo SDK 57 / React Native 0.86 (New Architecture).
 * Moving it is a deliberate change: bump PINNED_VERSION here, rebuild, and
 * re-verify with
 *
 *     gradlew :app:dependencyInsight --configuration debugRuntimeClasspath \
 *             --dependency com.razorpay:standard-core
 *
 * HOW
 * ---
 * A resolution rule rewrites the REQUESTED version before Gradle resolves it,
 * so `LATEST` is never looked up. It is applied to every project's
 * configurations — the `:app` classpaths that are packaged into the APK, and
 * the `:react-native-razorpay` library module that compiles against Checkout —
 * so nothing in the build sees a different standard-core.
 *
 * Nothing under node_modules is patched. The android/ folder is generated
 * (Continuous Native Generation), so the rule lives here and is re-applied by
 * every `expo prebuild`.
 *
 * IDEMPOTENT
 * ----------
 * The block is fenced by begin/end markers. On every prebuild an existing
 * block is REPLACED, never appended again, so repeated prebuilds leave exactly
 * one copy — and a changed PINNED_VERSION takes effect without --clean.
 */
const { withProjectBuildGradle } = require('expo/config-plugins');

const GROUP = 'com.razorpay';
const MODULE = 'standard-core';
const PINNED_VERSION = '1.7.22';

const BEGIN = '// @generated begin vtech-razorpay-standard-core-pin (plugins/withRazorpayStandardCorePin.js)';
const END = '// @generated end vtech-razorpay-standard-core-pin';

const BLOCK = [
  BEGIN,
  '// com.razorpay:checkout:1.6.41 asks for standard-core:LATEST, a floating version.',
  `// Pinned so every build ships the reviewed ${GROUP}:${MODULE}:${PINNED_VERSION}.`,
  'allprojects {',
  '  configurations.configureEach {',
  '    resolutionStrategy.eachDependency { details ->',
  `      if (details.requested.group == '${GROUP}' && details.requested.name == '${MODULE}') {`,
  `        details.useVersion('${PINNED_VERSION}')`,
  `        details.because('checkout:1.6.41 declares ${MODULE}:LATEST; pinned to the version verified with Expo SDK 57')`,
  '      }',
  '    }',
  '  }',
  '}',
  END,
].join('\n');

const FENCED = new RegExp(
  `${escapeRegExp(BEGIN)}[\\s\\S]*?${escapeRegExp(END)}`,
);

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** Insert the block once; replace it if a previous prebuild already wrote one. */
function applyPin(contents) {
  if (FENCED.test(contents)) return contents.replace(FENCED, BLOCK);
  return `${contents.replace(/\s*$/, '')}\n\n${BLOCK}\n`;
}

const withRazorpayStandardCorePin = (config) =>
  withProjectBuildGradle(config, (mod) => {
    if (mod.modResults.language !== 'groovy') {
      // Failing loudly beats a build that silently ships a floating dependency.
      throw new Error(
        `withRazorpayStandardCorePin: expected a Groovy android/build.gradle, got ${mod.modResults.language}. ` +
          'Port the resolution rule before building.',
      );
    }
    mod.modResults.contents = applyPin(mod.modResults.contents);
    return mod;
  });

module.exports = withRazorpayStandardCorePin;
module.exports.applyPin = applyPin;
module.exports.PINNED_VERSION = PINNED_VERSION;
