/**
 * ==========================================================================
 *  LOCAL RELEASE SIGNING — STAGING ONLY
 * ==========================================================================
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
const { withAppBuildGradle } = require('expo/config-plugins');

const TAG = 'vtech-staging-release-signing';
const CONFIG_NAME = 'marketplaceStaging';

const begin = (part) => `// @generated begin ${TAG}-${part} (plugins/withStagingReleaseSigning.js)`;
const end = (part) => `// @generated end ${TAG}-${part}`;

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fenced(part) {
  return new RegExp(`[ \\t]*${escapeRegExp(begin(part))}[\\s\\S]*?${escapeRegExp(end(part))}\\n?`, 'g');
}

/** The signing config itself, inside `signingConfigs { … }`. */
const SIGNING_CONFIG = [
  `        ${begin('config')}`,
  `        ${CONFIG_NAME} {`,
  "            def storePath = findProperty('MARKETPLACE_STAGING_STORE_FILE')",
  '            if (storePath) storeFile file(storePath)',
  "            storePassword findProperty('MARKETPLACE_STAGING_STORE_PASSWORD')",
  "            keyAlias findProperty('MARKETPLACE_STAGING_KEY_ALIAS')",
  "            keyPassword findProperty('MARKETPLACE_STAGING_KEY_PASSWORD')",
  '        }',
  `        ${end('config')}`,
].join('\n');

/** Refuse a release build that would not be signed with the staging key. */
const GUARD = [
  begin('guard'),
  '// Release builds of the staging app must be signed with the staging keystore.',
  '// Values are read from the Gradle user home and are never printed.',
  'gradle.taskGraph.whenReady { graph ->',
  "    def releaseTasks = [':app:assembleRelease', ':app:packageRelease', ':app:bundleRelease']",
  '    if (!releaseTasks.any { graph.hasTask(it) }) return',
  "    def names = ['MARKETPLACE_STAGING_STORE_FILE', 'MARKETPLACE_STAGING_KEY_ALIAS',",
  "                 'MARKETPLACE_STAGING_STORE_PASSWORD', 'MARKETPLACE_STAGING_KEY_PASSWORD']",
  '    def missing = names.findAll { !findProperty(it) }',
  '    if (!missing.isEmpty()) {',
  '        throw new GradleException("Staging release signing is not configured. Missing in " +',
  '            "%USERPROFILE%\\\\.gradle\\\\gradle.properties: ${missing.join(\', \')}")',
  '    }',
  "    def store = file(findProperty('MARKETPLACE_STAGING_STORE_FILE')).canonicalFile",
  '    if (!store.isFile()) {',
  '        throw new GradleException("MARKETPLACE_STAGING_STORE_FILE does not point at an existing file. " +',
  '            "Use an absolute path with forward slashes.")',
  '    }',
  '    def repoRoot = rootProject.rootDir.parentFile.parentFile.canonicalFile',
  '    if (store.path.startsWith(repoRoot.path + File.separator)) {',
  '        throw new GradleException("The staging keystore is inside the repository. Move it outside, e.g. %USERPROFILE%\\\\keys.")',
  '    }',
  '}',
  end('guard'),
].join('\n');

function applySigning(contents) {
  let out = contents.replace(fenced('config'), '').replace(fenced('guard'), '');

  // 1. The signing config, as the first entry of `signingConfigs {`.
  const signingConfigsOpen = /(\n[ \t]*signingConfigs\s*\{[ \t]*\n)/;
  if (!signingConfigsOpen.test(out)) {
    throw new Error('withStagingReleaseSigning: no `signingConfigs {` block in android/app/build.gradle.');
  }
  out = out.replace(signingConfigsOpen, `$1${SIGNING_CONFIG}\n`);

  // 2. The release build type uses it. Only the `release {` inside `buildTypes`.
  const buildTypesAt = out.search(/\n[ \t]*buildTypes\s*\{/);
  if (buildTypesAt === -1) {
    throw new Error('withStagingReleaseSigning: no `buildTypes {` block in android/app/build.gradle.');
  }
  const head = out.slice(0, buildTypesAt);
  const tail = out.slice(buildTypesAt);
  const releaseSigning = /(\n[ \t]*release\s*\{[\s\S]*?\n[ \t]*)signingConfig\s+signingConfigs\.\w+/;
  if (!releaseSigning.test(tail)) {
    throw new Error('withStagingReleaseSigning: the release build type has no `signingConfig` line to replace.');
  }
  out = head + tail.replace(releaseSigning, `$1signingConfig signingConfigs.${CONFIG_NAME}`);

  // 3. The fail-closed guard, at the end of the file.
  return `${out.replace(/\s*$/, '')}\n\n${GUARD}\n`;
}

const withStagingReleaseSigning = (config) =>
  withAppBuildGradle(config, (mod) => {
    const pkg = mod.android?.package ?? config.android?.package ?? '';
    if (!pkg.endsWith('.staging')) {
      throw new Error(
        `withStagingReleaseSigning: refusing to apply staging signing to "${pkg}". ` +
          'It is only for com.marketplace.app.staging (EXPO_PUBLIC_APP_ENV=staging).',
      );
    }
    if (mod.modResults.language !== 'groovy') {
      throw new Error(
        `withStagingReleaseSigning: expected a Groovy android/app/build.gradle, got ${mod.modResults.language}.`,
      );
    }
    mod.modResults.contents = applySigning(mod.modResults.contents);
    return mod;
  });

module.exports = withStagingReleaseSigning;
module.exports.applySigning = applySigning;
