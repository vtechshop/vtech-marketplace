import { registerDomainSubscribers } from '../domain/subscribers.js';
import platformFeeService from '../services/platformFee.service.js';

/**
 * Annual vendor platform fee jobs. Kept out of `housekeeping.js` so each can
 * be scheduled, mocked and switched off on its own.
 */

/**
 * Close fee attempts that outlived their window, asking the gateway first;
 * ask once about recently closed attempts (a capture whose webhook was lost);
 * then retry the automatic refund of any duplicate capture not yet returned.
 */
export async function runPlatformFeeSweep({ limit = 50 } = {}) {
  const result = await platformFeeService.expireStaleAttempts({ limit });
  const lateCaptures = await platformFeeService.recheckClosedAttempts({ limit: 20 });
  const duplicateRefunds = await platformFeeService.retryDuplicateRefunds({ limit: 20 });
  return {
    action: 'PLATFORM_FEE_SWEEP',
    limit,
    ...result,
    lateCaptures,
    duplicateRefunds,
    lateCaptured: lateCaptures.captured,
    duplicatesRefunded: duplicateRefunds.refunded,
    at: new Date().toISOString(),
  };
}

/** Reminders (30/7/1 days), grace and lapse notices. Idempotent per due date. */
export async function runPlatformFeeHousekeeping({ batchSize = 500 } = {}) {
  // The notices go out through the notification subscribers.
  registerDomainSubscribers();
  // Every approved seller, `batchSize` at a time — there is no overall cap.
  const result = await platformFeeService.runHousekeeping({ batchSize });
  return { action: 'PLATFORM_FEE_HOUSEKEEPING', batchSize, ...result, at: new Date().toISOString() };
}

export default { runPlatformFeeSweep, runPlatformFeeHousekeeping };
