/**
 * ==========================================================================
 *  LOCAL RELEASE SIGNING — STAGING ONLY
 * ==========================================================================
 *
 * The mechanics are shared with the Play upload signing and live in
 * `releaseSigning.js`; this file only says which key and which package.
 *
 * WHAT THIS DOES
 * --------------
 * Makes `gradlew :app:assembleRelease` sign the STAGING app
 * (com.marketplace.app.staging) with the operator's own staging keystore
 * instead of the template's `debug.keystore`.
 *
 * The android/ folder is generated (Continuous Native Generation), so editing
 * android/app/build.gradle by hand would be lost on the next
 * `expo prebuild --clean`. This plugin re-applies the change on every prebuild.
 *
 * NOTHING SECRET LIVES IN THE REPOSITORY
 * --------------------------------------
 * The generated Gradle code only NAMES four properties. Their values come from
 * the Gradle user home (%USERPROFILE%\.gradle\gradle.properties), which is
 * outside every repository:
 *
 *   MARKETPLACE_STAGING_STORE_FILE      absolute path, FORWARD slashes
 *   MARKETPLACE_STAGING_KEY_ALIAS
 *   MARKETPLACE_STAGING_STORE_PASSWORD
 *   MARKETPLACE_STAGING_KEY_PASSWORD
 *
 * Forward slashes because a .properties file reads `\k` as an escape: the path
 * C:\Users\Acer\keys\... silently becomes C:UsersAcerkeys... (the same trap
 * recorded in app.config.ts).
 *
 * FAILS CLOSED
 * ------------
 * Without the properties, AGP does not fail — it quietly produces an UNSIGNED
 * `app-release-unsigned.apk`, or, with the template untouched, one signed with
 * the publicly known debug key. Neither is acceptable for a build handed to
 * people. So a release task is refused before it starts when:
 *   - any of the four properties is missing,
 *   - the keystore file does not exist,
 *   - the keystore sits inside the repository.
 * Debug builds are untouched and need none of this.
 *
 * NEVER THE PRODUCTION IDENTITY
 * -----------------------------
 * app.config.ts applies this plugin only when EXPO_PUBLIC_APP_ENV=staging, and
 * the plugin refuses to run unless the package ends in `.staging`. A staging
 * key on the production package (or the reverse) is a mistake that cannot be
 * undone once a build is installed.
 *
 * IDEMPOTENT
 * ----------
 * Every insertion is fenced by begin/end markers and REPLACED on each prebuild,
 * never appended twice.
 */
const releaseSigning = require('./releaseSigning');

const withStagingReleaseSigning = releaseSigning({
  pluginName: 'withStagingReleaseSigning',
  tag: 'vtech-staging-release-signing',
  configName: 'marketplaceStaging',
  propertyPrefix: 'MARKETPLACE_STAGING',
  label: 'staging',
  accepts: (pkg) => pkg.endsWith('.staging'),
  acceptsHelp: 'It is only for com.marketplace.app.staging (EXPO_PUBLIC_APP_ENV=staging).',
});

module.exports = withStagingReleaseSigning;
module.exports.applySigning = withStagingReleaseSigning.applySigning;
