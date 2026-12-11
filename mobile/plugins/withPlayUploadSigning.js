/**
 * ==========================================================================
 *  LOCAL RELEASE SIGNING — THE GOOGLE PLAY UPLOAD KEY
 * ==========================================================================
 *
 * Makes `gradlew :app:bundleRelease` sign the STORE app (com.vtech.agrimarket)
 * with the operator's Play UPLOAD key. Google Play App Signing holds the key the
 * app is finally signed with; this key only proves an upload came from us, and
 * Play can reset it if it is ever lost.
 *
 * The values come from the Gradle user home
 * (%USERPROFILE%\.gradle\gradle.properties), never from the repository:
 *
 *   AGRIMARKET_UPLOAD_STORE_FILE      absolute path, FORWARD slashes
 *   AGRIMARKET_UPLOAD_KEY_ALIAS
 *   AGRIMARKET_UPLOAD_STORE_PASSWORD
 *   AGRIMARKET_UPLOAD_KEY_PASSWORD
 *
 * app.config.ts applies this only when EXPO_PUBLIC_APP_ENV=production, and it
 * refuses any package but com.vtech.agrimarket. How it works, and why it fails
 * closed, is in `releaseSigning.js`.
 */
const releaseSigning = require('./releaseSigning');

const PLAY_PACKAGE = 'com.vtech.agrimarket';

const withPlayUploadSigning = releaseSigning({
  pluginName: 'withPlayUploadSigning',
  tag: 'vtech-play-upload-signing',
  configName: 'agrimarketUpload',
  propertyPrefix: 'AGRIMARKET_UPLOAD',
  label: 'Play upload',
  accepts: (pkg) => pkg === PLAY_PACKAGE,
  acceptsHelp: `It is only for ${PLAY_PACKAGE} (EXPO_PUBLIC_APP_ENV=production).`,
});

module.exports = withPlayUploadSigning;
module.exports.applySigning = withPlayUploadSigning.applySigning;
