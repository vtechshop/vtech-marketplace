import { DOMAIN_EVENTS, on } from '../domain/events.js';
import { FEATURES } from '../constants/featureSwitches.js';
import { isFeatureEnabled } from './featureSwitches.service.js';
import { ensureHandle } from './productHandles.service.js';
import logger from '../config/logger.js';

/**
 * ==========================================================================
 *  STORE SUBSCRIBERS (SaaS S4b)
 * ==========================================================================
 *
 * A product that goes on sale (approved, or reinstated) gets its store handle
 * — but only while the `stores` switch is on. While it is off nothing is
 * written; migration 037 gives every product its handle before the switch is
 * turned on, and re-running 037 is safe. A product without a handle is still
 * reached by its id, so nothing breaks either way.
 *
 * Never throws into the product flow: a failure is logged and the approval
 * stands.
 *
 * Registration is idempotent, like the other subscriber modules.
 */

let registered = false;
let unsubscribers = [];

async function giveHandle({ productId }) {
  try {
    if (!(await isFeatureEnabled(FEATURES.STORES))) return;
    await ensureHandle(productId);
  } catch (error) {
    logger.warn('Could not give a product its store handle', {
      productId: String(productId),
      message: error.message,
    });
  }
}

export function registerStoreSubscribers() {
  if (registered) return unsubscribers;
  unsubscribers = [
    on(DOMAIN_EVENTS.PRODUCT_APPROVED, giveHandle),
    on(DOMAIN_EVENTS.PRODUCT_REINSTATED, giveHandle),
  ];
  registered = true;
  return unsubscribers;
}

export function __unregisterStoreSubscribers() {
  for (const off of unsubscribers) off();
  unsubscribers = [];
  registered = false;
}
