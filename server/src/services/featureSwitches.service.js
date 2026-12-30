import PlatformSetting from '../models/PlatformSetting.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';
import { FEATURE_SWITCHES, featureSwitch } from '../constants/featureSwitches.js';
import { recordAudit } from './auditLog.service.js';
import platformSettingsService from './platformSettings.service.js';
import ApiError from '../utils/ApiError.js';
import logger from '../config/logger.js';
import env from '../config/env.js';
import Migration from '../models/Migration.js';

/**
 * ==========================================================================
 *  FEATURE SWITCHES (SaaS S2): what is on, and who changed it
 * ==========================================================================
 *
 * READ through the same short-lived settings cache as maintenance mode, so a
 * switch is checked on hot paths (every listing page asks about Sponsor Ads)
 * without a database read each time. A change made here clears that cache at
 * once.
 *
 * ENFORCED ON THE SERVER. The admin screens only show and change the value.
 * What a switch does is decided where the feature lives: `requireFeature` on
 * the routes that start new use, and `isFeatureEnabled` inside the serving
 * code. A client that ignores the switch gets the same answer as one that
 * respects it.
 *
 * WHEN SETTINGS CANNOT BE READ, every switch reads as its DEFAULT. Sponsor Ads
 * and Ask AI keep working, and features not built yet stay off. A failing
 * settings query must not switch the storefront's advertising off, and must
 * never switch a future feature on.
 */

/**
 * Can this switch be turned on here? A built feature always can. One still
 * being built can only where FEATURE_PREVIEW names it, which `config/env.js`
 * empties in production, so production can never switch an unfinished
 * feature on.
 */
function isAvailable(entry) {
  if (entry.available) return true;
  // Checked here as well as in config/env.js: belt and braces.
  return !env.isProduction && (env.featurePreview ?? []).includes(entry.key);
}

function resolve(settings, entry) {
  // A feature that is not available is off, whatever is stored. The admin API
  // refuses to turn one on; this also covers a value written directly.
  if (!isAvailable(entry)) return false;
  const stored = settings?.features?.[entry.field];
  return typeof stored === 'boolean' ? stored : entry.defaultEnabled;
}

function definitionFor(key) {
  const entry = featureSwitch(key);
  if (!entry) throw new TypeError(`Unknown feature switch: ${key}`);
  return entry;
}

/** Is this feature on right now? Never throws for a known key. */
export async function isFeatureEnabled(key, { fresh = false } = {}) {
  const entry = definitionFor(key);
  const settings = await platformSettingsService.current({ fresh });
  return resolve(settings, entry);
}

/** Every switch, as the admin screens show it. */
export async function listFeatures({ fresh = false } = {}) {
  const settings = await platformSettingsService.current({ fresh });
  return FEATURE_SWITCHES.map((entry) => ({
    key: entry.key,
    label: entry.label,
    description: entry.description,
    offMeans: entry.offMeans,
    enabled: resolve(settings, entry),
    defaultEnabled: entry.defaultEnabled,
    available: isAvailable(entry),
  }));
}

/**
 * Turn one switch on or off.
 *
 * One switch per call, so every audit row names exactly one decision. Asking
 * for the state it is already in changes nothing and writes no row. The route
 * has already checked PLATFORM_FEATURES_MANAGE.
 *
 * Only `features.<field>` and `updatedBy` are written. Nothing a switch guards
 * is touched: no campaign, booking, conversation or history is changed or
 * removed.
 */
export async function setFeature(key, enabled, { actorId, req } = {}) {
  const entry = definitionFor(key);

  if (enabled === true && !isAvailable(entry)) {
    throw ApiError.conflict(`${entry.label} is not available yet, so it cannot be switched on.`, {
      code: 'FEATURE_NOT_AVAILABLE',
    });
  }

  /**
   * A switch whose feature depends on a migration (indexes that its safety
   * relies on) cannot be turned on in production before that migration has
   * been applied there. Turning it OFF is always allowed. Elsewhere, test and
   * development databases build their indexes on boot (`autoIndex`).
   */
  if (enabled === true && entry.requiresMigration && env.isProduction) {
    const applied = await Migration.exists({ name: entry.requiresMigration });
    if (!applied) {
      throw ApiError.conflict(
        `${entry.label} cannot be switched on until migration ${entry.requiresMigration} has been run.`,
        { code: 'FEATURE_MIGRATION_PENDING' },
      );
    }
  }

  const settings = await PlatformSetting.current();
  const before = resolve(settings, entry);

  if (before === enabled) {
    return { changed: false, features: await listFeatures({ fresh: true }) };
  }

  if (!settings.features) settings.features = {};
  settings.features[entry.field] = enabled;
  settings.updatedBy = actorId ?? null;
  await settings.save();
  platformSettingsService.invalidate();

  await recordAudit({
    req,
    actor: actorId,
    action: AUDIT_ACTIONS.FEATURE_SWITCH_CHANGED,
    resourceType: 'PlatformSetting',
    resourceId: settings._id,
    message: `${entry.label} switched ${enabled ? 'ON' : 'OFF'}`,
    // Keyed by the switch's stored field name (which has no dot), so the row
    // keeps its name: the audit diff drops fields equal before and after.
    before: { [entry.field]: before },
    after: { [entry.field]: enabled },
  }).catch((error) => {
    logger.error('Could not audit a feature switch change', {
      feature: entry.key,
      message: error.message,
    });
  });

  return { changed: true, features: await listFeatures({ fresh: true }) };
}

/**
 * Route guard: refuse NEW use of a feature that is switched off.
 *
 * 403 with code FEATURE_DISABLED and a message a person can read. Put it on
 * the routes that start something (create, submit, bid), never on the ones
 * that read, pause or end what already exists: switching a feature off must
 * not lock anybody out of their own data.
 */
export function requireFeature(key) {
  const entry = definitionFor(key);
  return async function requireFeatureMiddleware(_req, _res, next) {
    try {
      if (await isFeatureEnabled(entry.key)) return next();
      return next(
        ApiError.forbidden(`${entry.label} is switched off on this platform right now.`, {
          code: 'FEATURE_DISABLED',
        }),
      );
    } catch (error) {
      return next(error);
    }
  };
}

export const featureSwitchesService = Object.freeze({
  isFeatureEnabled,
  listFeatures,
  setFeature,
  requireFeature,
});

export default featureSwitchesService;
