/**
 * ==========================================================================
 *  LOCAL RELEASE SIGNING — shared by the staging and the Play upload plugins
 * ==========================================================================
 *
 * WHAT THIS DOES
 * --------------
 * Makes `gradlew :app:assembleRelease` / `:app:bundleRelease` sign one app
 * variant with the operator's own keystore instead of the template's
 * `debug.keystore`.
 *
 * The android/ folder is generated (Continuous Native Generation), so editing
 * android/app/build.gradle by hand would be lost on the next
 * `expo prebuild --clean`. A plugin re-applies the change on every prebuild.
 *
 * NOTHING SECRET LIVES IN THE REPOSITORY
 * --------------------------------------
 * The generated Gradle code only NAMES four properties. Their values come from
 * the Gradle user home (%USERPROFILE%\.gradle\gradle.properties), which is
 * outside every repository:
 *
 *   <PREFIX>_STORE_FILE      absolute path, FORWARD slashes
 *   <PREFIX>_KEY_ALIAS
 *   <PREFIX>_STORE_PASSWORD
 *   <PREFIX>_KEY_PASSWORD
 *
 * Forward slashes because a .properties file reads `\k` as an escape: the path
 * C:\Users\Acer\keys\... silently becomes C:UsersAcerkeys... (the same trap
 * recorded in app.config.ts).
 *
 * FAILS CLOSED
 * ------------
 * Without the properties, AGP does not fail — it quietly produces an UNSIGNED
 * build, or, with the template untouched, one signed with the publicly known
 * debug key. Neither is acceptable for a build handed to people or to a store.
 * So a release task is refused before it starts when:
 *   - any of the four properties is missing,
 *   - the keystore file does not exist,
 *   - the keystore sits inside the repository.
 * Debug builds are untouched and need none of this.
 *
 * ONE KEY, ONE PACKAGE
 * --------------------
 * Each plugin names the one package it may sign and refuses any other. A
 * staging key on the store package (or the reverse) is a mistake that cannot
 * be undone once a build is installed or uploaded.
 *
 * IDEMPOTENT
 * ----------
 * Every insertion is fenced by begin/end markers and REPLACED on each prebuild,
 * never appended twice.
 */
const { withAppBuildGradle } = require('expo/config-plugins');

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @param {object} options
 * @param {string} options.pluginName      for error messages, e.g. withStagingReleaseSigning
 * @param {string} options.tag             marker tag in the generated Gradle code
 * @param {string} options.configName      the Gradle signing config's name
 * @param {string} options.propertyPrefix  e.g. MARKETPLACE_STAGING
 * @param {string} options.label           "staging" / "Play upload" — in messages
 * @param {(pkg: string) => boolean} options.accepts   the one package it may sign
 * @param {string} options.acceptsHelp     what `accepts` wants, for the refusal
 */
function releaseSigning({ pluginName, tag, configName, propertyPrefix, label, accepts, acceptsHelp }) {
  const begin = (part) => `// @generated begin ${tag}-${part} (plugins/${pluginName}.js)`;
  const end = (part) => `// @generated end ${tag}-${part}`;
  const fenced = (part) =>
    new RegExp(`[ \\t]*${escapeRegExp(begin(part))}[\\s\\S]*?${escapeRegExp(end(part))}\\n?`, 'g');

  const Label = label.charAt(0).toUpperCase() + label.slice(1);
  const STORE_FILE = `${propertyPrefix}_STORE_FILE`;
  const KEY_ALIAS = `${propertyPrefix}_KEY_ALIAS`;
  const STORE_PASSWORD = `${propertyPrefix}_STORE_PASSWORD`;
  const KEY_PASSWORD = `${propertyPrefix}_KEY_PASSWORD`;

  /** The signing config itself, inside `signingConfigs { … }`. */
  const SIGNING_CONFIG = [
    `        ${begin('config')}`,
    `        ${configName} {`,
    `            def storePath = findProperty('${STORE_FILE}')`,
    '            if (storePath) storeFile file(storePath)',
    `            storePassword findProperty('${STORE_PASSWORD}')`,
    `            keyAlias findProperty('${KEY_ALIAS}')`,
    `            keyPassword findProperty('${KEY_PASSWORD}')`,
    '        }',
    `        ${end('config')}`,
  ].join('\n');

  /** Refuse a release build that would not be signed with this key. */
  const GUARD = [
    begin('guard'),
    `// Release builds of this app must be signed with the ${label} keystore.`,
    '// Values are read from the Gradle user home and are never printed.',
    'gradle.taskGraph.whenReady { graph ->',
    "    def releaseTasks = [':app:assembleRelease', ':app:packageRelease', ':app:bundleRelease']",
    '    if (!releaseTasks.any { graph.hasTask(it) }) return',
    `    def names = ['${STORE_FILE}', '${KEY_ALIAS}',`,
    `                 '${STORE_PASSWORD}', '${KEY_PASSWORD}']`,
    '    def missing = names.findAll { !findProperty(it) }',
    '    if (!missing.isEmpty()) {',
    `        throw new GradleException("${Label} release signing is not configured. Missing in " +`,
    '            "%USERPROFILE%\\\\.gradle\\\\gradle.properties: ${missing.join(\', \')}")',
    '    }',
    `    def store = file(findProperty('${STORE_FILE}')).canonicalFile`,
    '    if (!store.isFile()) {',
    `        throw new GradleException("${STORE_FILE} does not point at an existing file. " +`,
    '            "Use an absolute path with forward slashes.")',
    '    }',
    '    def repoRoot = rootProject.rootDir.parentFile.parentFile.canonicalFile',
    '    if (store.path.startsWith(repoRoot.path + File.separator)) {',
    `        throw new GradleException("The ${label} keystore is inside the repository. Move it outside, e.g. %USERPROFILE%\\\\keys.")`,
    '    }',
    '}',
    end('guard'),
  ].join('\n');

  function applySigning(contents) {
    let out = contents.replace(fenced('config'), '').replace(fenced('guard'), '');

    // 1. The signing config, as the first entry of `signingConfigs {`.
    const signingConfigsOpen = /(\n[ \t]*signingConfigs\s*\{[ \t]*\n)/;
    if (!signingConfigsOpen.test(out)) {
      throw new Error(`${pluginName}: no \`signingConfigs {\` block in android/app/build.gradle.`);
    }
    out = out.replace(signingConfigsOpen, `$1${SIGNING_CONFIG}\n`);

    // 2. The release build type uses it. Only the `release {` inside `buildTypes`.
    const buildTypesAt = out.search(/\n[ \t]*buildTypes\s*\{/);
    if (buildTypesAt === -1) {
      throw new Error(`${pluginName}: no \`buildTypes {\` block in android/app/build.gradle.`);
    }
    const head = out.slice(0, buildTypesAt);
    const tail = out.slice(buildTypesAt);
    const releaseSigning = /(\n[ \t]*release\s*\{[\s\S]*?\n[ \t]*)signingConfig\s+signingConfigs\.\w+/;
    if (!releaseSigning.test(tail)) {
      throw new Error(`${pluginName}: the release build type has no \`signingConfig\` line to replace.`);
    }
    out = head + tail.replace(releaseSigning, `$1signingConfig signingConfigs.${configName}`);

    // 3. The fail-closed guard, at the end of the file.
    return `${out.replace(/\s*$/, '')}\n\n${GUARD}\n`;
  }

  const plugin = (config) =>
    withAppBuildGradle(config, (mod) => {
      const pkg = mod.android?.package ?? config.android?.package ?? '';
      if (!accepts(pkg)) {
        throw new Error(`${pluginName}: refusing to apply ${label} signing to "${pkg}". ${acceptsHelp}`);
      }
      if (mod.modResults.language !== 'groovy') {
        throw new Error(`${pluginName}: expected a Groovy android/app/build.gradle, got ${mod.modResults.language}.`);
      }
      mod.modResults.contents = applySigning(mod.modResults.contents);
      return mod;
    });

  plugin.applySigning = applySigning;
  return plugin;
}

module.exports = releaseSigning;
