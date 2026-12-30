import PlatformSetting from '../models/PlatformSetting.js';
import { CHANNELS } from '../constants/status.js';
import logger from '../config/logger.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import env from '../config/env.js';
import ApiError from '../utils/ApiError.js';
import { PERMISSIONS, hasPermission } from '../constants/permissions.js';
import { ALWAYS_REQUIRED_DOCUMENTS, BUYER_DOCUMENT_TYPES } from '../constants/b2bVerification.js';

/**
 * ==========================================================================
 *  PLATFORM SETTINGS — operational values, never secrets.
 * ==========================================================================
 *
 * THE ALLOWLIST IS THE SECURITY BOUNDARY
 * --------------------------------------
 * `update()` reads named fields one at a time. It never spreads a request body,
 * never calls `Object.assign`, and never passes a caller's object to
 * `updateOne`. A field this file does not name cannot be written, whatever
 * arrives — which is the mass-assignment protection J28 asks for, expressed as
 * code rather than as a rule somebody has to remember.
 *
 * The model backs this up with `strict: 'throw'`: even a direct write carrying
 * an undeclared key fails loudly instead of being silently dropped.
 *
 * THE CACHE, AND WHY IT IS SHORT
 * ------------------------------
 * Maintenance mode is checked on EVERY request. A database read per request
 * would make the middleware the platform's slowest component, so the settings
 * are cached for a few seconds.
 *
 * A few seconds, not minutes: the whole point of maintenance mode is that
 * somebody flips it during an incident and expects it to take effect. A long
 * cache would mean turning it on and watching traffic continue. `update()`
 * invalidates immediately, so the delay only ever applies to a change made by
 * another process.
 */

/** Short by design. See the note above. */
const CACHE_TTL_MS = 5_000;

let cached = null;
let cachedAt = 0;

/**
 * The current settings, cached.
 *
 * Falls back to safe defaults if the database is unreachable rather than
 * throwing: a settings read failing must not take down every request in the
 * platform, and "assume not in maintenance" is the correct failure direction —
 * the alternative locks everybody out because a query timed out.
 */
export async function current({ fresh = false } = {}) {
  if (!fresh && cached && Date.now() - cachedAt < CACHE_TTL_MS) return cached;

  try {
    cached = await PlatformSetting.current();
    cachedAt = Date.now();
    return cached;
  } catch (error) {
    logger.error('Could not read platform settings', { message: error.message });
    // Serve whatever was last known; otherwise let the caller treat it as
    // "no settings", which every consumer reads as defaults.
    return cached;
  }
}

/** Drop the cache. Called on every write, and by tests between specs. */
export function invalidate() {
  cached = null;
  cachedAt = 0;
}

/**
 * Is the platform in maintenance right now?
 *
 * Returns `{ enabled, message }`. Never throws — the middleware that calls it
 * runs in front of every request.
 */
export async function maintenanceState() {
  const settings = await current();
  return {
    enabled: settings?.maintenance?.enabled ?? false,
    message: settings?.maintenance?.message ?? null,
  };
}

/* ========================================================================== *
 * The allowlist
 * ========================================================================== */

/**
 * Update settings.
 *
 * EXPLICIT FIELD BY EXPLICIT FIELD. Adding a setting means adding a line here,
 * which is the point: it is a decision, taken once, in a file somebody reviews.
 *
 * Turning maintenance ON records who did it and when, because "who took the
 * platform down at 03:12" is the first question asked afterwards.
 */
export async function update(patch = {}, { actorId, req } = {}) {
  const settings = await PlatformSetting.current();

  const before = {
    platformName: settings.platformName,
    supportEmail: settings.supportEmail,
    maintenanceEnabled: settings.maintenance?.enabled ?? false,
    sellerRegistrationOpen: settings.limits?.sellerRegistrationOpen ?? true,
    affiliateRegistrationOpen: settings.affiliateProgramme?.open ?? false,
    maxSponsoredSlots: settings.limits?.maxSponsoredSlots ?? 3,
    platformFeeBasisPoints: settings.settlement?.platformFeeBasisPoints ?? 1000,
    b2cFeeBasisPoints: settings.settlement?.b2cFeeBasisPoints ?? null,
    b2bFeeBasisPoints: settings.settlement?.b2bFeeBasisPoints ?? null,
    sellerHoldDays: settings.settlement?.sellerHoldDays ?? 7,
    minimumPayoutAmount: settings.settlement?.minimumPayoutAmount ?? 10_000,
    sellerPayoutRequestsOpen: settings.settlement?.sellerPayoutRequestsOpen ?? true,
    suspendedSellerPayoutsAllowed: settings.settlement?.suspendedSellerPayoutsAllowed ?? false,
    codEnabled: settings.cod?.enabled ?? false,
    codMaxOrderAmount: settings.cod?.maxOrderAmount ?? null,
    aiAutoApproveEnabled: settings.aiAutoApprove?.enabled ?? false,
    b2bVerification: b2bVerificationSnapshot(settings),
  };

  /**
   * Phase 3.5 — AI auto-approval. Checked BEFORE anything is changed, so a
   * refused request changes nothing at all.
   *
   * The route already requires `platform:settings:manage`. This switch decides
   * whether the server approves and publishes products by itself, so it also
   * requires `product:approve` — the permission of the decision it delegates.
   * And it cannot be turned ON where the deployment does not allow it: a switch
   * that shows ON and does nothing would be a lie to the administrator.
   */
  if (patch.aiAutoApprove?.enabled !== undefined) {
    if (!hasPermission(req?.auth?.roles ?? [], PERMISSIONS.PRODUCT_APPROVE)) {
      throw ApiError.forbidden('Changing AI auto-approval requires permission to approve products');
    }
    if (patch.aiAutoApprove.enabled === true && !env.AI_AUTO_APPROVE_ALLOWED) {
      throw ApiError.conflict('AI auto-approval is not allowed in this deployment (AI_AUTO_APPROVE_ALLOWED is off)');
    }
  }

  if (patch.platformName !== undefined) settings.platformName = patch.platformName;
  if (patch.supportEmail !== undefined) settings.supportEmail = patch.supportEmail;

  if (patch.maintenance?.message !== undefined) {
    settings.maintenance.message = patch.maintenance.message;
  }

  if (patch.maintenance?.enabled !== undefined) {
    const turningOn = patch.maintenance.enabled && !settings.maintenance.enabled;
    settings.maintenance.enabled = patch.maintenance.enabled;
    settings.maintenance.enabledAt = turningOn ? new Date() : null;
    settings.maintenance.enabledBy = turningOn ? (actorId ?? null) : null;
  }

  if (patch.limits?.sellerRegistrationOpen !== undefined) {
    settings.limits.sellerRegistrationOpen = patch.limits.sellerRegistrationOpen;
  }
  if (patch.limits?.affiliateRegistrationOpen !== undefined) {
    // The switch keeps its API name; the value lives in `affiliateProgramme`
    // (see models/PlatformSetting.js), with who changed it and when.
    if (!settings.affiliateProgramme) settings.affiliateProgramme = {};
    if (settings.affiliateProgramme.open !== patch.limits.affiliateRegistrationOpen) {
      settings.affiliateProgramme.changedAt = new Date();
      settings.affiliateProgramme.changedBy = actorId ?? null;
    }
    settings.affiliateProgramme.open = patch.limits.affiliateRegistrationOpen;
  }
  if (patch.limits?.maxSponsoredSlots !== undefined) {
    settings.limits.maxSponsoredSlots = patch.limits.maxSponsoredSlots;
  }

  /**
   * Phase K settlement policy. Still field by explicit field.
   *
   * These are the highest-consequence values in this function: the fee rate
   * decides what every seller earns from tomorrow's orders, and the hold period
   * decides when they can collect it. Which is exactly why they go through the
   * same named allowlist and the same audit row as everything else, rather than
   * a convenient `Object.assign(settings.settlement, patch.settlement)`.
   *
   * Changing them is NOT retroactive — each ledger entry carries the rate it
   * was settled at.
   */
  if (patch.settlement?.platformFeeBasisPoints !== undefined) {
    settings.settlement.platformFeeBasisPoints = patch.settlement.platformFeeBasisPoints;
  }
  /**
   * `null` is a meaningful value here, not an absence: it clears a per-channel
   * override and returns that channel to the platform rate. So the check is
   * `!== undefined`, and passing `null` must be allowed through.
   */
  if (patch.settlement?.b2cFeeBasisPoints !== undefined) {
    settings.settlement.b2cFeeBasisPoints = patch.settlement.b2cFeeBasisPoints;
  }
  if (patch.settlement?.b2bFeeBasisPoints !== undefined) {
    settings.settlement.b2bFeeBasisPoints = patch.settlement.b2bFeeBasisPoints;
  }
  if (patch.settlement?.sellerHoldDays !== undefined) {
    settings.settlement.sellerHoldDays = patch.settlement.sellerHoldDays;
  }
  if (patch.settlement?.minimumPayoutAmount !== undefined) {
    settings.settlement.minimumPayoutAmount = patch.settlement.minimumPayoutAmount;
  }
  if (patch.settlement?.destinationChangeCoolingHours !== undefined) {
    settings.settlement.destinationChangeCoolingHours =
      patch.settlement.destinationChangeCoolingHours;
  }
  if (patch.settlement?.sellerPayoutRequestsOpen !== undefined) {
    settings.settlement.sellerPayoutRequestsOpen = patch.settlement.sellerPayoutRequestsOpen;
  }
  if (patch.settlement?.suspendedSellerPayoutsAllowed !== undefined) {
    settings.settlement.suspendedSellerPayoutsAllowed =
      patch.settlement.suspendedSellerPayoutsAllowed;
  }

  /**
   * Cash on delivery. Named fields, like everything above. `maxOrderAmount:
   * null` is a real value — it lifts the ceiling — so the check is
   * `!== undefined` and null passes through.
   */
  if (patch.cod?.enabled !== undefined) settings.cod.enabled = patch.cod.enabled;
  if (patch.cod?.maxOrderAmount !== undefined) settings.cod.maxOrderAmount = patch.cod.maxOrderAmount;

  if (patch.aiAutoApprove?.enabled !== undefined) {
    const turningOn = patch.aiAutoApprove.enabled && !settings.aiAutoApprove.enabled;
    const turningOff = !patch.aiAutoApprove.enabled && settings.aiAutoApprove.enabled;
    settings.aiAutoApprove.enabled = patch.aiAutoApprove.enabled;
    // Only reviews completed after THIS moment qualify. Off clears it, so the
    // next "on" opens a new window rather than reaching back over the gap.
    if (turningOn) {
      settings.aiAutoApprove.enabledAt = new Date();
      settings.aiAutoApprove.enabledBy = actorId ?? null;
    } else if (turningOff) {
      settings.aiAutoApprove.enabledAt = null;
      settings.aiAutoApprove.enabledBy = null;
    }
  }

  applyB2bVerificationPatch(settings, patch.b2bVerification, actorId);

  settings.updatedBy = actorId ?? null;
  await settings.save();

  invalidate();

  const after = {
    platformName: settings.platformName,
    supportEmail: settings.supportEmail,
    maintenanceEnabled: settings.maintenance.enabled,
    sellerRegistrationOpen: settings.limits.sellerRegistrationOpen,
    affiliateRegistrationOpen: settings.affiliateProgramme?.open ?? false,
    maxSponsoredSlots: settings.limits.maxSponsoredSlots,
    platformFeeBasisPoints: settings.settlement.platformFeeBasisPoints,
    sellerHoldDays: settings.settlement.sellerHoldDays,
    minimumPayoutAmount: settings.settlement.minimumPayoutAmount,
    sellerPayoutRequestsOpen: settings.settlement.sellerPayoutRequestsOpen,
    suspendedSellerPayoutsAllowed: settings.settlement.suspendedSellerPayoutsAllowed,
    codEnabled: settings.cod?.enabled ?? false,
    codMaxOrderAmount: settings.cod?.maxOrderAmount ?? null,
    aiAutoApproveEnabled: settings.aiAutoApprove?.enabled ?? false,
    b2bVerification: b2bVerificationSnapshot(settings),
  };

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.PLATFORM_SETTINGS_CHANGED,
    resourceType: 'PlatformSetting',
    resourceId: settings._id,
    message: 'Platform settings updated',
    before,
    after,
  }).catch(() => {});

  /**
   * A SECOND, DEDICATED ROW WHEN THE MAINTENANCE FLAG ACTUALLY FLIPS.
   *
   * Every other setting here is policy; this one is an outage. "Who took the
   * platform down, and when" is the first question asked afterwards, and
   * answering it by scanning every `PLATFORM_SETTINGS_CHANGED` row for a
   * `maintenanceEnabled` delta is the kind of search nobody runs at 03:12.
   * `MAINTENANCE_MODE_CHANGED` makes it one filtered query.
   *
   * Only on a genuine transition — repeating a PATCH that leaves the flag where
   * it already was is not an incident and does not deserve a row.
   */
  // Like maintenance: who let the server approve products by itself, and when,
  // is one filtered query — and only a genuine flip writes a row.
  if (before.aiAutoApproveEnabled !== after.aiAutoApproveEnabled) {
    await recordAudit({
      req,
      actor: actorId,
      action: AUDIT_ACTIONS.AI_AUTO_APPROVE_SETTING_CHANGED,
      resourceType: 'PlatformSetting',
      resourceId: settings._id,
      message: after.aiAutoApproveEnabled
        ? 'AI auto-approval ENABLED (applies only to reviews completed from now on)'
        : 'AI auto-approval disabled',
      before: { enabled: before.aiAutoApproveEnabled },
      after: { enabled: after.aiAutoApproveEnabled, enabledAt: settings.aiAutoApprove.enabledAt },
    }).catch(() => {});
  }

  if (before.maintenanceEnabled !== after.maintenanceEnabled) {
    await recordAudit({
      req,
      actor: actorId,
      action: AUDIT_ACTIONS.MAINTENANCE_MODE_CHANGED,
      resourceType: 'PlatformSetting',
      resourceId: settings._id,
      message: after.maintenanceEnabled
        ? `Maintenance mode ENABLED: ${settings.maintenance.message}`
        : 'Maintenance mode disabled',
      before: { enabled: before.maintenanceEnabled },
      after: { enabled: after.maintenanceEnabled },
    }).catch(() => {});
  }

  return settings;
}

/**
 * Whether the Create Account page accepts affiliate applications right now.
 * Closed unless a Super Admin opened it (models/PlatformSetting.js).
 */
/* -------------------------------------------------------------------------- *
 * Phase 3 — business buyer verification
 * -------------------------------------------------------------------------- */

function b2bVerificationSnapshot(settings) {
  const block = settings.b2bVerification ?? {};
  return {
    enforced: block.enforced ?? false,
    requiredDocumentTypes: [...(block.requiredDocumentTypes ?? [])],
    optionalDocumentTypes: [...(block.optionalDocumentTypes ?? [])],
    acceptMaskedAadhaar: block.acceptMaskedAadhaar ?? false,
    reapplyCooldownDays: block.reapplyCooldownDays ?? null,
    maxApplicationsPerAccount: block.maxApplicationsPerAccount ?? null,
    documentRetentionDays: block.documentRetentionDays ?? null,
  };
}

/**
 * Field by field, like the rest of `update()`. PAN and GST certificate are
 * put back into the required list whatever the patch says: the owner decided
 * they are always mandatory, and a setting must not be able to undo that.
 */
function applyB2bVerificationPatch(settings, patch, actorId) {
  if (!patch) return;
  if (!settings.b2bVerification) settings.b2bVerification = {};
  const block = settings.b2bVerification;

  if (patch.enforced !== undefined && block.enforced !== patch.enforced) {
    block.enforced = patch.enforced;
    block.changedAt = new Date();
    block.changedBy = actorId ?? null;
  }
  if (patch.requiredDocumentTypes !== undefined) {
    block.requiredDocumentTypes = [
      ...new Set([...ALWAYS_REQUIRED_DOCUMENTS, ...patch.requiredDocumentTypes]),
    ];
  }
  if (patch.optionalDocumentTypes !== undefined) {
    block.optionalDocumentTypes = [...new Set(patch.optionalDocumentTypes)];
  }
  // A type is never both: required wins.
  if (patch.requiredDocumentTypes !== undefined || patch.optionalDocumentTypes !== undefined) {
    const required = new Set(block.requiredDocumentTypes ?? []);
    block.optionalDocumentTypes = (block.optionalDocumentTypes ?? []).filter((type) => !required.has(type));
  }
  if (patch.acceptMaskedAadhaar !== undefined) block.acceptMaskedAadhaar = patch.acceptMaskedAadhaar;
  if (patch.reapplyCooldownDays !== undefined) block.reapplyCooldownDays = patch.reapplyCooldownDays;
  if (patch.maxApplicationsPerAccount !== undefined) {
    block.maxApplicationsPerAccount = patch.maxApplicationsPerAccount;
  }
  if (patch.documentRetentionDays !== undefined) block.documentRetentionDays = patch.documentRetentionDays;
}

/**
 * The verification policy, every default resolved. Unreadable settings read
 * as NOT enforced — the legacy behaviour, which is what production runs today.
 */
export async function b2bVerificationConfig({ fresh = false } = {}) {
  const settings = await current({ fresh });
  const block = settings?.b2bVerification ?? {};
  const required = [...new Set([...ALWAYS_REQUIRED_DOCUMENTS, ...(block.requiredDocumentTypes ?? [])])];
  const optional = (block.optionalDocumentTypes ?? []).filter((type) => !required.includes(type));
  if (block.acceptMaskedAadhaar === true && !optional.includes(BUYER_DOCUMENT_TYPES.MASKED_AADHAAR)) {
    optional.push(BUYER_DOCUMENT_TYPES.MASKED_AADHAAR);
  }
  return {
    enforced: block.enforced === true,
    requiredDocumentTypes: required.filter((type) => type !== BUYER_DOCUMENT_TYPES.MASKED_AADHAAR),
    // Aadhaar is never required (owner's decision): only offered, and only when allowed.
    optionalDocumentTypes: block.acceptMaskedAadhaar === true
      ? optional
      : optional.filter((type) => type !== BUYER_DOCUMENT_TYPES.MASKED_AADHAAR),
    acceptMaskedAadhaar: block.acceptMaskedAadhaar === true,
    reapplyCooldownDays: Number.isInteger(block.reapplyCooldownDays) ? block.reapplyCooldownDays : null,
    maxApplicationsPerAccount: Number.isInteger(block.maxApplicationsPerAccount)
      ? block.maxApplicationsPerAccount
      : null,
    documentRetentionDays: Number.isInteger(block.documentRetentionDays) ? block.documentRetentionDays : null,
  };
}

/**
 * Whether new seller registrations are accepted, as a Super Admin set it.
 *
 * Defaults to OPEN, as the setting always has: a platform that never touched
 * the switch keeps accepting sellers. Closing it stops NEW registrations only;
 * a seller who already registered can still finish verification.
 */
export async function sellerRegistrationOpen({ fresh = false } = {}) {
  const settings = await current({ fresh });
  return settings?.limits?.sellerRegistrationOpen !== false;
}

export async function affiliateRegistrationOpen({ fresh = false } = {}) {
  const settings = await current({ fresh });
  // Unreadable settings read as closed: the safe direction for opening a programme.
  return settings?.affiliateProgramme?.open === true;
}

/**
 * The settlement policy, with every default resolved.
 *
 * Services call THIS rather than reading `settings.settlement.x ?? default`
 * themselves. Scattering the fallbacks means a missing field defaults to 10% in
 * one file and 0% in another, and the difference is somebody's money.
 */
export async function settlementConfig({ fresh = false } = {}) {
  const settings = await current({ fresh });

  return Object.freeze({
    platformFeeBasisPoints: settings.settlement?.platformFeeBasisPoints ?? 1000,
    b2cFeeBasisPoints: settings.settlement?.b2cFeeBasisPoints ?? null,
    b2bFeeBasisPoints: settings.settlement?.b2bFeeBasisPoints ?? null,
    sellerHoldDays: settings.settlement?.sellerHoldDays ?? 7,
    minimumPayoutAmount: settings.settlement?.minimumPayoutAmount ?? 10_000,
    destinationChangeCoolingHours: settings.settlement?.destinationChangeCoolingHours ?? 24,
    sellerPayoutRequestsOpen: settings.settlement?.sellerPayoutRequestsOpen ?? true,
    suspendedSellerPayoutsAllowed: settings.settlement?.suspendedSellerPayoutsAllowed ?? false,
  });
}

/**
 * Cash-on-delivery policy, as the checkout reads it.
 *
 * Read through the same cached `current()` as everything else, so a change an
 * administrator saves reaches the next checkout — `update` invalidates it.
 */
export async function codConfig({ fresh = false } = {}) {
  const settings = await current({ fresh });

  return Object.freeze({
    enabled: settings.cod?.enabled ?? false,
    maxOrderAmount: settings.cod?.maxOrderAmount ?? null,
  });
}

/**
 * The commission rate that applies to a sale on this channel.
 *
 * ---------------------------------------------------------------------------
 * THE RATE IS CHOSEN FROM `Order.channel`, WHICH THE SERVER WROTE
 * ---------------------------------------------------------------------------
 * Not from a request field, not from a cart flag, not from anything a client
 * can influence. `Order.channel` is set when the order is created, from the
 * buyer's own capability — a retail customer cannot place a B2B order, and the
 * B2B routes are behind `B2B_QUOTE_REQUEST`. So by the time settlement runs,
 * the channel is a fact about the order rather than an assertion about it.
 *
 * A per-channel rate of `null` inherits `platformFeeBasisPoints`. That is the
 * whole backward-compatibility story: a platform that has never configured a
 * split settles exactly as it did before, and nothing needs migrating.
 *
 * An unrecognised channel also inherits, rather than throwing. A settlement
 * that refuses to run because a new channel was added is a seller who does not
 * get paid; falling back to the platform rate is the recoverable answer, and
 * the ledger entry records which rate was used either way.
 *
 * @param {object} config   the frozen object from `settlementConfig()`
 * @param {string} channel  CHANNELS.B2C | CHANNELS.B2B
 * @returns {number} integer basis points
 */
export function feeBasisPointsForChannel(_config, _channel) {
  /**
   * NO COMMISSION ON PRODUCT SALES — ON ANY CHANNEL, BY ANY PAYMENT METHOD.
   *
   * Business rule: the platform earns nothing from a product sale (online,
   * cash on delivery, retail or wholesale, one seller or several); its revenue
   * is the vendors' platform fee and advertising. Every product settlement
   * reads its rate here, so the rule is enforced in this one place.
   *
   * The stored `platformFeeBasisPoints` / per-channel settings are kept (an
   * older admin screen still writes them) but no longer decide anything; the
   * channel is still accepted so callers and the ledger's `feeBasisPoints`
   * keep their shape.
   */
  return PRODUCT_COMMISSION_BASIS_POINTS;
}

/** The platform's commission on any product sale: none. */
export const PRODUCT_COMMISSION_BASIS_POINTS = 0;

export const platformSettingsService = Object.freeze({
  affiliateRegistrationOpen,
  sellerRegistrationOpen,
  b2bVerificationConfig,
  settlementConfig,
  codConfig,
  feeBasisPointsForChannel,
  current,
  invalidate,
  maintenanceState,
  update,
});

export default platformSettingsService;
