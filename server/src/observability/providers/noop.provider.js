/**
 * The default: telemetry goes nowhere.
 *
 * This is the honest default for a platform with no tracker configured. The
 * alternative — defaulting to the console provider — would double every error
 * line in the logs of every deployment that has not thought about telemetry
 * yet, and "the logs are twice as long" is how people learn to ignore them.
 *
 * Structured logging still happens regardless: `config/logger.js` writes the
 * line whether or not a provider takes it. Nothing is LOST when this provider
 * is in play — the events simply are not forwarded anywhere a pager can see.
 *
 * `productionSafety.js` warns (never fatally) when production boots on this.
 * A platform that cannot page anyone is degraded, not down, and refusing to
 * boot over it would be an outage caused by a monitoring gap.
 */

const noopProvider = {
  name: 'noop',
  capture() {},
};

export default noopProvider;
