/**
 * ==========================================================================
 *  SAFE EXTERNAL LINKS  (Phase N12)
 * ==========================================================================
 *
 * The server now rejects anything but http/https in a user-supplied URL field
 * (server/src/modules/shared/url.validation.js), which is where the real fix
 * belongs. This is the second layer, and it exists for two specific reasons
 * rather than as decoration:
 *
 *   1. ROWS THAT PREDATE THE VALIDATOR. Validation guards new writes. Every
 *      `trackingUrl` already stored was written under the old rule, and no
 *      migration can retro-validate a field whose safe values are unknowable.
 *      The render is the only place that sees what is actually there.
 *
 *   2. THE SINK IS HERE. `href` is what executes. A rule enforced only at the
 *      boundary is a rule that stops applying the moment a new endpoint, an
 *      import, or an admin tool writes to that field by another path.
 *
 * `target="_blank" rel="noopener noreferrer"` is NOT a defence against this.
 * Those attributes govern the window relationship for a navigation, and a
 * `javascript:` href is not a navigation — it is script execution in the
 * current document, with the current session.
 */

const SAFE_PROTOCOLS = new Set(['http:', 'https:']);

/**
 * The URL if it is safe to put in an `href`, otherwise `null`.
 *
 * Returning null rather than a sanitised string is deliberate: the caller then
 * has to decide what to render instead, and "no link" is a better answer than a
 * link that quietly goes somewhere else.
 *
 * Parsed with the browser's own `URL`, so the decision is made on the value the
 * browser would act on — after case folding and normalisation — rather than on
 * the text as typed. `JaVaScRiPt:` and `javascript:` are the same thing here.
 */
export function safeExternalUrl(value) {
  if (typeof value !== 'string' || value.trim() === '') return null;
  try {
    return SAFE_PROTOCOLS.has(new URL(value.trim()).protocol) ? value.trim() : null;
  } catch {
    return null;
  }
}

export default safeExternalUrl;
