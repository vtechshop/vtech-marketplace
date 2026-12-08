import { describe, it, expect, beforeEach, vi } from 'vitest';
import { registerAndLogin } from '../helpers/api.js';
import { ROLES } from '../../src/constants/roles.js';
import env from '../../src/config/env.js';
import User from '../../src/models/User.js';
import NotificationDelivery from '../../src/models/NotificationDelivery.js';
import PlatformSetting from '../../src/models/PlatformSetting.js';
import notificationService from '../../src/services/notification.service.js';
import notificationDeliveryService from '../../src/services/notificationDelivery.service.js';
import notificationTemplateService from '../../src/services/notificationTemplate.service.js';
import platformSettingsService from '../../src/services/platformSettings.service.js';
import { DELIVERY_STATUS } from '../../src/constants/notifications.js';
import {
  __resetMockEmailProvider,
  __sentEmails,
} from '../../src/services/notification/providers/mock.provider.js';
import { runNotificationDeliveries } from '../../src/maintenance/notificationDeliveries.js';

/**
 * ==========================================================================
 *  THE SCHEDULED DELIVERY JOB, AGAINST A REAL DATABASE
 * ==========================================================================
 *
 * `maintenanceScheduler.test.js` proves the job is on a timer. This file proves
 * what one run of it does: that it sends what is due, retries on the backoff
 * and no sooner, recovers what a crashed worker left behind, and — because it
 * now runs every minute on every instance — that no email is sent twice
 * however the runs overlap.
 *
 * "Sent" is read from the mock transport's own record of what it transmitted,
 * not from our delivery rows: a duplicate is something the recipient sees, so
 * that is where it is counted.
 */

/**
 * A window onto the real email provider at the moment it is asked to send.
 * The provider itself is untouched; this only lets a test look at the
 * delivery's lease mid-send, which is the one moment a second worker could
 * take it.
 */
const probe = vi.hoisted(() => ({ onSend: null }));

vi.mock('../../src/services/notification/providers/index.js', async () => {
  const actual = await vi.importActual('../../src/services/notification/providers/index.js');
  const watched = (provider) =>
    provider && {
      ...provider,
      async send(input) {
        if (probe.onSend) await probe.onSend(input);
        return provider.send(input);
      },
    };
  const getEmailProvider = (name) => watched(actual.getEmailProvider(name));
  return {
    ...actual,
    getEmailProvider,
    default: { ...actual.default, getEmailProvider },
  };
});

const MINUTE = 60_000;

beforeEach(async () => {
  probe.onSend = null;
  await PlatformSetting.deleteMany({});
  platformSettingsService.invalidate();
  notificationTemplateService.invalidateTemplateCache();
  __resetMockEmailProvider();
});

let sequence = 0;

/**
 * One customer with one queued notification. The mock transport decides the
 * outcome from the address: `softfail@` is a transient failure, anything else
 * is accepted.
 */
async function queueEmail(address = `buyer${(sequence += 1)}@example.test`) {
  const account = await registerAndLogin({ role: ROLES.CUSTOMER });
  await User.updateOne({ _id: account.user.id }, { $set: { email: address } });

  await notificationService.create({
    type: 'ORDER_PAYMENT_SUCCESS',
    recipientId: account.user.id,
    scope: 'order',
    scopeId: `scheduled-${(sequence += 1)}`,
    data: { orderNumber: 'ORD-SCHED', amount: '₹100.00' },
  });

  const delivery = await NotificationDelivery.findOne({ recipient: account.user.id, channel: 'EMAIL' });
  expect(delivery, 'no email delivery was queued').not.toBeNull();
  return { address, delivery };
}

const sentTo = (address) => __sentEmails().filter((email) => email.to === address).length;
const reload = (delivery) => NotificationDelivery.findById(delivery._id);

/** A worker claimed this delivery and then died: PROCESSING, lease long expired. */
const abandon = (delivery) =>
  NotificationDelivery.updateOne(
    { _id: delivery._id },
    {
      $set: {
        status: DELIVERY_STATUS.PROCESSING,
        processingStartedAt: new Date(Date.now() - 60 * MINUTE),
        leaseUntil: new Date(Date.now() - 30 * MINUTE),
        leaseOwner: 'dead-worker',
      },
    },
  );

describe('the scheduled notification delivery job', () => {
  it('sends a queued email with nobody asking, and a second run sends nothing more', async () => {
    const { address, delivery } = await queueEmail();
    expect(delivery.status).toBe(DELIVERY_STATUS.PENDING);

    const result = await runNotificationDeliveries();
    expect(result.sent).toBeGreaterThanOrEqual(1);
    expect(result.recovered).toBe(0);

    const after = await reload(delivery);
    expect(after.status).toBe(DELIVERY_STATUS.SENT);
    expect(after.sentAt).toBeTruthy();
    expect(after.providerReference).toBeTruthy();
    expect(after.attempts).toBe(1);
    expect(sentTo(address)).toBe(1);

    // The next tick finds nothing due: a sent email is never sent again.
    const again = await runNotificationDeliveries();
    expect(again.claimed).toBe(0);
    expect(sentTo(address)).toBe(1);
  });

  it('retries a transient failure on the backoff, never sooner, and gives up within the limit', async () => {
    const { delivery } = await queueEmail('softfail@example.test');

    await runNotificationDeliveries();
    let after = await reload(delivery);
    expect(after.status).toBe(DELIVERY_STATUS.RETRYING);
    expect(after.lastFailureKind).toBe('TRANSIENT');
    expect(after.nextAttemptAt.getTime()).toBeGreaterThan(Date.now());

    // A minute-by-minute scheduler must not turn the backoff into a hammer:
    // the next tick, before the retry is due, leaves it alone.
    await runNotificationDeliveries();
    expect((await reload(delivery)).attempts, 'retried before its backoff was up').toBe(1);

    for (let i = 0; i < env.NOTIFICATION_MAX_ATTEMPTS + 2; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      await NotificationDelivery.updateOne(
        { _id: delivery._id },
        { $set: { nextAttemptAt: new Date(Date.now() - 1_000) } },
      );
      // eslint-disable-next-line no-await-in-loop
      await runNotificationDeliveries();
      // eslint-disable-next-line no-await-in-loop
      after = await reload(delivery);
      if (after.status === DELIVERY_STATUS.PERMANENTLY_FAILED) break;
    }

    // Bounded, and the failure is recorded rather than hidden.
    expect(after.status).toBe(DELIVERY_STATUS.PERMANENTLY_FAILED);
    expect(after.attempts).toBe(env.NOTIFICATION_MAX_ATTEMPTS);
    expect(after.failureReason).toBeTruthy();
    expect(after.attemptHistory).toHaveLength(env.NOTIFICATION_MAX_ATTEMPTS);
  });

  it('recovers a delivery whose worker crashed mid-send, and sends it exactly once', async () => {
    const { address, delivery } = await queueEmail();
    await abandon(delivery);

    const result = await runNotificationDeliveries();
    expect(result.recovered, 'the stale delivery was not recovered').toBe(1);

    const after = await reload(delivery);
    expect(after.status).toBe(DELIVERY_STATUS.SENT);
    expect(after.leaseOwner).toBeNull();
    expect(after.leaseUntil).toBeNull();
    expect(sentTo(address)).toBe(1);
  });

  it('a crash after the provider accepted the message does not send it a second time', async () => {
    const { address, delivery } = await queueEmail();

    await runNotificationDeliveries();
    expect(sentTo(address)).toBe(1);

    // The worker's send went through, then it died before recording SENT.
    await abandon(delivery);

    const result = await runNotificationDeliveries();
    expect(result.recovered).toBe(1);

    // Re-sent under the same idempotency key, so the transport recognises the
    // repeat: one email in the recipient's inbox, the row honestly SENT.
    expect(sentTo(address), 'a recovered delivery reached the recipient twice').toBe(1);
    expect((await reload(delivery)).status).toBe(DELIVERY_STATUS.SENT);
  });

  it('leaves a delivery that a live worker is still sending alone', async () => {
    const { address, delivery } = await queueEmail();
    await NotificationDelivery.updateOne(
      { _id: delivery._id },
      {
        $set: {
          status: DELIVERY_STATUS.PROCESSING,
          leaseUntil: new Date(Date.now() + 5 * MINUTE),
          leaseOwner: 'busy-worker',
          attempts: 1,
        },
      },
    );

    await runNotificationDeliveries();

    const after = await reload(delivery);
    expect(after.status).toBe(DELIVERY_STATUS.PROCESSING);
    expect(after.leaseOwner).toBe('busy-worker');
    expect(after.attempts).toBe(1);
    expect(sentTo(address)).toBe(0);
  });

  it('two instances running the job at the same moment send each email exactly once', async () => {
    const queued = [await queueEmail(), await queueEmail(), await queueEmail()];
    const due = await NotificationDelivery.countDocuments({ status: DELIVERY_STATUS.PENDING });

    const runs = await Promise.all([runNotificationDeliveries(), runNotificationDeliveries()]);

    // The claim is atomic: across both instances, each due row once.
    expect(runs[0].claimed + runs[1].claimed).toBe(due);

    for (const { address, delivery } of queued) {
      // eslint-disable-next-line no-await-in-loop
      const after = await reload(delivery);
      expect(after.status).toBe(DELIVERY_STATUS.SENT);
      expect(after.attempts).toBe(1);
      expect(after.attemptHistory).toHaveLength(1);
      expect(sentTo(address), `${address} received a duplicate`).toBe(1);
    }
  });

  it('a delivery claimed late in a long sweep still holds a full lease while it is sent', async () => {
    /**
     * A sweep reads its clock once and then sends one delivery at a time. Here
     * that clock was read ten minutes ago — the position of the last claim in
     * a long batch against a slow provider. A lease measured from that clock
     * would be expired as it was granted, and a second instance would take the
     * delivery while it was still being sent.
     */
    const { address, delivery } = await queueEmail();
    await NotificationDelivery.updateOne(
      { _id: delivery._id },
      { $set: { nextAttemptAt: new Date(Date.now() - 20 * MINUTE) } },
    );

    let observed = null;
    probe.onSend = async ({ to }) => {
      if (to !== address || observed) return;
      const midSend = await reload(delivery);
      // Another instance's sweep, on the real clock, while this one is sending.
      const rival = await notificationDeliveryService.processDue({});
      observed = { at: Date.now(), leaseUntil: midSend.leaseUntil, rival, afterRival: await reload(delivery) };
    };

    await runNotificationDeliveries({ now: new Date(Date.now() - 10 * MINUTE) });

    expect(observed, 'the provider was never asked to send').not.toBeNull();
    const leaseLeft = observed.leaseUntil.getTime() - observed.at;
    expect(leaseLeft, 'the lease was already expired when the send began').toBeGreaterThan(
      (env.NOTIFICATION_LEASE_MINUTES - 1) * MINUTE,
    );
    // The rival did not take it: still one attempt, still this worker's lease.
    expect(observed.afterRival.attempts).toBe(1);
    expect(observed.afterRival.status).toBe(DELIVERY_STATUS.PROCESSING);

    const after = await reload(delivery);
    expect(after.status).toBe(DELIVERY_STATUS.SENT);
    expect(after.attempts).toBe(1);
    expect(after.attemptHistory).toHaveLength(1);
    expect(sentTo(address)).toBe(1);
  });
});
