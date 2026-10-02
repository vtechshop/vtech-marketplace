import { rfqService } from '../services/rfq.service.js';
import { quotationService } from '../services/quotation.service.js';

/**
 * ==========================================================================
 *  B2B EXPIRY — requests and quotations whose date has passed
 * ==========================================================================
 *
 * An RFQ carries an `expiresAt` and a quotation a `validUntil`. Both services
 * have always known how to retire one that has lapsed (`expireOverdue`,
 * `expireLapsed`), and nothing ever called either: a request past its deadline
 * went on reading "waiting", and the notifications that say it expired were
 * never sent. This is the one entry point the scheduler calls for both.
 *
 * It adds no rule of its own. What "expired" means, which statuses may expire
 * and who is told are the services' to decide; this only makes sure BOTH run,
 * and that one failing does not stop the other.
 *
 * SAFE TO RUN AGAIN, AND FROM TWO PROCESSES. A record that has expired no
 * longer matches either sweep's query, each write is conditional on the status
 * that was read, and the notifications are keyed on the record — so a second
 * run, or a second instance, changes nothing and tells nobody twice.
 */

/** Per-sweep bound. If more are due, the next run takes the next batch. */
export const DEFAULT_LIMIT = 100;

export async function runB2BExpiry({ limit = DEFAULT_LIMIT, now = new Date() } = {}) {
  const failures = [];

  const attempt = async (name, sweep) => {
    try {
      return await sweep();
    } catch (error) {
      failures.push({ name, error });
      return { expired: 0, examined: 0, failed: true };
    }
  };

  const rfqs = await attempt('rfq.expireOverdue', () => rfqService.expireOverdue({ limit, now }));
  const quotations = await attempt('quotation.expireLapsed', () =>
    quotationService.expireLapsed({ limit, now }),
  );

  // Both were tried. Now say that one of them failed, so the scheduler logs it.
  if (failures.length > 0) {
    const error = new Error(
      `B2B expiry failed in ${failures.map((failure) => failure.name).join(', ')}: ${failures
        .map((failure) => failure.error?.message ?? String(failure.error))
        .join('; ')}`,
    );
    error.result = { rfqs, quotations };
    throw error;
  }

  return { rfqs, quotations };
}

export default runB2BExpiry;
