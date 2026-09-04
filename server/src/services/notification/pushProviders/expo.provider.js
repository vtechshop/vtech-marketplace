import env from '../../../config/env.js';
import logger from '../../../config/logger.js';
import { PUSH_RESULT, PUSH_FAILURE_KIND } from '../push.contract.js';

/**
 * ==========================================================================
 *  EXPO PUSH SERVICE  (Phase P C6)
 * ==========================================================================
 *
 * The real transport. Expo's push service fronts both FCM (Android) and APNs
 * (iOS) behind one HTTP endpoint, which is why it fits an app built with Expo:
 * one credential, one payload shape, both platforms.
 *
 * IT IS ISOLATED BEHIND THE CONTRACT, DELIBERATELY. Nothing outside this file
 * knows Expo exists. Replacing it with direct FCM + APNs later means writing
 * one module against `push.contract.js` and changing `PUSH_PROVIDER` — no
 * delivery, retry or preference logic moves.
 *
 * ---------------------------------------------------------------------------
 * THE CREDENTIAL IS SERVER-SIDE, ALWAYS
 * ---------------------------------------------------------------------------
 * `PUSH_PROVIDER_SECRET` is an Expo access token. It lives in the server
 * environment beside `EMAIL_API_KEY` and is never referenced by the mobile
 * app — a credential in a bundle is a credential in a zip file anyone can
 * download. The registry refuses to return this provider without it.
 *
 * ---------------------------------------------------------------------------
 * BATCHING
 * ---------------------------------------------------------------------------
 * Expo accepts up to 100 messages per request. One person's handsets are
 * always far below that, so a single call covers a notification — but the
 * chunking is here rather than assumed, because a vendor account shared across
 * a warehouse can legitimately have more.
 */

const ENDPOINT = 'https://exp.host/--/api/v2/push/send';
const MAX_PER_REQUEST = 100;
const TIMEOUT_MS = 15_000;

/** Expo's own error codes for a token that will never work again. */
const PERMANENT_TOKEN_ERRORS = new Set([
  'DeviceNotRegistered',
  'InvalidCredentials',
  'MessageTooBig',
]);

function chunk(items, size) {
  const out = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export const expoPushProvider = {
  name: 'expo',

  async send({ tokens, title, body, data, idempotencyKey, notificationId }) {
    const list = Array.isArray(tokens) ? tokens.filter(Boolean) : [];

    if (list.length === 0) {
      return {
        status: PUSH_RESULT.FAILED,
        failureKind: PUSH_FAILURE_KIND.PERMANENT,
        failure: 'No devices',
      };
    }

    const invalidTokens = [];
    let accepted = 0;
    let temporaryFailure = false;
    let unknown = false;

    for (const batch of chunk(list, MAX_PER_REQUEST)) {
      const messages = batch.map((token) => ({
        to: token,
        title,
        body,
        // The deep-link path and a reference. Never business detail — see
        // notification.push.service.js for why the body stays thin.
        data,
        sound: null,
        channelId: 'default',
        priority: 'default',
      }));

      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), TIMEOUT_MS);

      try {
        const response = await fetch(ENDPOINT, {
          method: 'POST',
          headers: {
            Accept: 'application/json',
            'Content-Type': 'application/json',
            Authorization: `Bearer ${env.PUSH_PROVIDER_SECRET}`,
            // Expo honours this for de-duplication, and it is derived from the
            // delivery id so a retry presents the same key.
            'Idempotency-Key': idempotencyKey,
          },
          body: JSON.stringify(messages),
          signal: controller.signal,
        });

        if (response.status === 429 || response.status >= 500) {
          temporaryFailure = true;
          continue;
        }

        if (!response.ok) {
          // A 4xx that is not a rate limit is our mistake, not the network's.
          logger.error('Push provider rejected the request', {
            notificationId: notificationId ?? null,
            status: response.status,
          });
          return {
            status: PUSH_RESULT.FAILED,
            failureKind: PUSH_FAILURE_KIND.PERMANENT,
            failure: `Provider responded ${response.status}`,
          };
        }

        const payload = await response.json();
        const tickets = Array.isArray(payload?.data) ? payload.data : [];

        tickets.forEach((ticket, index) => {
          if (ticket?.status === 'ok') {
            accepted += 1;
            return;
          }
          const code = ticket?.details?.error;
          if (PERMANENT_TOKEN_ERRORS.has(code)) {
            // This handset is gone. Reported so the service deactivates it —
            // otherwise it is retried on every notification for ever and the
            // provider eventually throttles the whole sender.
            invalidTokens.push(batch[index]);
          } else {
            temporaryFailure = true;
          }
        });
      } catch (error) {
        // A timeout or a dropped connection says nothing about whether the
        // provider accepted the batch. UNKNOWN is the honest answer, and the
        // delivery service will not retry it blindly.
        unknown = true;
        logger.warn('Push provider call did not complete', {
          notificationId: notificationId ?? null,
          reason: error?.name === 'AbortError' ? 'timeout' : 'network',
        });
      } finally {
        clearTimeout(timeout);
      }
    }

    if (accepted > 0) {
      // At least one handset was reached. See the contract for why a partial
      // batch is a success.
      return {
        status: PUSH_RESULT.SENT,
        providerReference: `expo_${idempotencyKey.slice(0, 16)}`,
        invalidTokens,
      };
    }

    if (unknown) {
      return { status: PUSH_RESULT.UNKNOWN, failureKind: PUSH_FAILURE_KIND.UNKNOWN, invalidTokens };
    }

    if (temporaryFailure) {
      return {
        status: PUSH_RESULT.FAILED,
        failureKind: PUSH_FAILURE_KIND.TEMPORARY,
        failure: 'Provider throttled or unavailable',
        invalidTokens,
      };
    }

    return {
      status: PUSH_RESULT.FAILED,
      failureKind: PUSH_FAILURE_KIND.PERMANENT,
      failure: 'No deliverable device',
      invalidTokens,
    };
  },
};

export default expoPushProvider;
