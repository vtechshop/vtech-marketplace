import env from '../../config/env.js';
import logger from '../../config/logger.js';
import { getEmailProvider } from '../../services/notification/providers/index.js';
import { SEND_STATUS } from '../../services/notification/provider.contract.js';

/**
 * ==========================================================================
 *  THE PASSWORD RESET EMAIL
 * ==========================================================================
 *
 * WHY THIS DOES NOT GO THROUGH THE NOTIFICATION SUBSYSTEM
 * ------------------------------------------------------
 * Every other outbound message on this platform is a `Notification` document,
 * and that is the right default: it gives preferences, retries, delivery
 * records and an in-app copy. This one message cannot use it, for a reason that
 * is specific to what it carries.
 *
 * `notification.service.create()` persists the template variables on the
 * notification document (`data: safeData`) so the email can be rendered later,
 * on retry, by a worker. For every existing type that is an order number or an
 * amount. Here it would be the reset token — a live bearer credential — written
 * in plaintext into a collection that is read by the in-app notification list,
 * returned by admin notification endpoints, and kept long after the link
 * expires. Hashing the token in `passwordresettokens` and then storing the raw
 * value next door in `notifications` would defeat the hashing entirely.
 *
 * `create()` also renders and requires an IN_APP copy unconditionally. An
 * in-app reset link is not merely redundant — a person who can read their own
 * notification list is a person who is already signed in, so the only party it
 * helps is one who has a session and wants the password.
 *
 * So this sends once, synchronously, directly through the configured transport,
 * and keeps nothing. A failure is reported to the caller and logged WITHOUT the
 * token.
 *
 * WHAT IS DELIBERATELY ABSENT
 * ---------------------------
 * No retry. A reset link that arrives late is one the person has already given
 * up on and requested again, and a queued retry is a second live credential for
 * the same account sitting in a queue. Asking again is the retry.
 */

/**
 * The idempotency key handed to the transport.
 *
 * Derived from the token's own HASH, never the raw token: the key is echoed
 * into provider logs and our own, and the raw value must not appear in either.
 * One issued link is one email, and a provider that de-duplicates on this key
 * cannot be made to send the same link twice.
 */
function idempotencyKeyFor(tokenHash) {
  return `password-reset:${tokenHash.slice(0, 32)}`;
}

/** Escapes the few characters that could break out of the HTML body. */
function escapeHtml(value) {
  return String(value)
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function bodyText({ name, resetUrl, minutes }) {
  return [
    `Hello ${name},`,
    '',
    'Someone asked to reset the password for your account. If that was you, open',
    'the link below to choose a new one:',
    '',
    resetUrl,
    '',
    `The link works once and expires in ${minutes} minutes.`,
    '',
    'If you did not ask for this, you can ignore this email — your password has',
    'not changed and nobody has been given access to your account.',
  ].join('\n');
}

/**
 * Send the reset link.
 *
 * NEVER THROWS. Returns `{ sent, reason? }`. The caller is an endpoint that
 * must answer identically whether or not the address belongs to an account, so
 * it cannot afford an exception that only happens in the branch where the
 * account exists — the timing and the status code would both give the answer
 * away.
 */
export async function sendPasswordResetEmail({ to, name, token, tokenHash, expiresAt }) {
  const provider = getEmailProvider();

  if (!provider) {
    /**
     * Email is not configured. Loud, because a deployment in this state has a
     * password reset flow that issues tokens nobody can ever receive — and the
     * endpoint deliberately reports success to the caller regardless, so this
     * log is the only place the truth appears.
     */
    logger.error('Password reset requested but no email transport is configured', {
      // Not `email…` keys: those are redacted from logs as personal data.
      provider: env.EMAIL_PROVIDER,
      fromAddressConfigured: Boolean(env.EMAIL_FROM),
    });
    return { sent: false, reason: 'EMAIL_NOT_CONFIGURED' };
  }

  const resetUrl = `${env.appUrl}/reset-password?token=${encodeURIComponent(token)}`;
  const minutes = Math.max(1, Math.round((expiresAt.getTime() - Date.now()) / 60_000));
  const text = bodyText({ name, resetUrl, minutes });

  try {
    const result = await provider.send({
      to,
      subject: 'Reset your password',
      text,
      // Built by escaping the same plain text, so there is no second version to
      // keep in sync and no markup a variable can break out of.
      html: `<p>${escapeHtml(text).replaceAll('\n', '<br />')}</p>`,
      idempotencyKey: idempotencyKeyFor(tokenHash),
      notificationId: null,
    });

    if (result?.status === SEND_STATUS.SENT) return { sent: true };

    logger.warn('Password reset email was not accepted by the transport', {
      status: result?.status ?? 'NO_RESULT',
      failureKind: result?.failureKind ?? null,
    });
    return { sent: false, reason: result?.status ?? 'NO_RESULT' };
  } catch (error) {
    // The message, never the token — this string reaches the log files.
    logger.error('Password reset email transport failed', { message: error.message });
    return { sent: false, reason: 'TRANSPORT_ERROR' };
  }
}

export default sendPasswordResetEmail;
