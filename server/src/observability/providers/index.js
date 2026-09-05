import env from '../../config/env.js';
import { assertTelemetryShape } from '../telemetry.contract.js';
import noopProvider from './noop.provider.js';
import consoleProvider from './console.provider.js';
import memoryProvider from './memory.provider.js';

/**
 * The telemetry registry.
 *
 * Same structure as `payment/providers/index.js` — one map, one resolver, the
 * environment decides — with one deliberate difference, explained below.
 *
 * ADDING A REAL TRACKER
 * ---------------------
 *   1. Write `providers/<name>.provider.js` implementing telemetry.contract.js.
 *   2. Register it in the map below.
 *   3. Set TELEMETRY_PROVIDER=<name> plus its credentials, and add those to
 *      config/env.js.
 *
 * `docs/OBSERVABILITY.md` has complete Sentry and OpenTelemetry adapters.
 *
 * ---------------------------------------------------------------------------
 * WHY THIS RESOLVER DOES NOT THROW, AND THE PAYMENT ONE DOES
 * ---------------------------------------------------------------------------
 * `payment/providers/index.js` throws when the configured provider is missing
 * or is the mock in production. That is right: it runs at the moment money
 * would move, and refusing is safer than proceeding.
 *
 * This resolver runs from inside `logger.error()`, on the error path, while
 * something has already gone wrong. A throw there converts a handled failure
 * into an unhandled one and can take down the process that was trying to
 * report it — the monitoring equivalent of a smoke alarm that starts fires.
 *
 * So misconfiguration degrades to `noop` and is reported through two channels
 * that are safe to fail into:
 *
 *   - `config/productionSafety.js` refuses to boot production on the in-memory
 *     provider, exactly as it refuses a test-scale rate limit
 *   - `observability/health.js` reports the resolution, so `/health/ready`
 *     shows a tracker that did not load
 *
 * The environment value itself cannot be wrong at this point: `env.js` types
 * TELEMETRY_PROVIDER as an enum, so an unknown name fails at boot with the rest
 * of the configuration. The fallback below is defence for the case where the
 * registry and the enum drift apart.
 */

const REGISTRY = new Map(
  [noopProvider, consoleProvider, memoryProvider].map((provider) => [
    provider.name,
    assertTelemetryShape(provider),
  ]),
);

/** Provider names this build can actually use. */
export function availableProviders() {
  return [...REGISTRY.keys()];
}

/**
 * Resolved once, at first use, and cached.
 *
 * Re-resolving per event would put a map lookup and a production check on every
 * log line. Caching also means the answer cannot change under a running
 * process, which is what makes `/health/ready` able to report it truthfully.
 */
let resolved = null;

export function getProvider(name = env.TELEMETRY_PROVIDER) {
  if (resolved && resolved.name === name) return resolved.provider;

  const provider = REGISTRY.get(name);

  if (!provider) {
    resolved = { name, provider: noopProvider, degraded: `unknown provider "${name}"` };
    return noopProvider;
  }

  if (env.isProduction && provider.name === 'memory') {
    resolved = {
      name,
      provider: noopProvider,
      degraded: 'the in-memory provider is refused in production',
    };
    return noopProvider;
  }

  resolved = { name, provider, degraded: null };
  return provider;
}

/**
 * What actually got resolved, for the health endpoint.
 *
 * Reports the resolution rather than the configuration: "you asked for X, you
 * are running Y, because Z". A health check that echoed the environment
 * variable would say everything was fine while events went nowhere.
 */
export function resolutionStatus() {
  if (!resolved) getProvider();

  return {
    configured: resolved.name,
    active: resolved.provider.name,
    degraded: resolved.degraded,
  };
}

/** Test seam: forget the cached resolution so a suite can change the variable. */
export function resetResolution() {
  resolved = null;
}

export default { getProvider, availableProviders, resolutionStatus, resetResolution };
