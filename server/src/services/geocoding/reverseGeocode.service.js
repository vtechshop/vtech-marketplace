import env from '../../config/env.js';
import logger from '../../config/logger.js';

/**
 * ==========================================================================
 *  REVERSE GEOCODING: COORDINATES → A DRAFT ADDRESS
 * ==========================================================================
 *
 * Used only by "Use current location" on the address form. The answer is a
 * DRAFT: it prefills the form, the customer checks and edits it, and only the
 * ordinary "Save address" stores anything. Nothing here saves an address.
 *
 * NEVER AN ERROR FOR THE CUSTOMER
 * -------------------------------
 * Every outcome is an answer: `{ resolved: true, address }` or
 * `{ resolved: false, reason }`. A lookup that is switched off, finds nothing,
 * times out or meets a provider outage leaves the customer exactly where the
 * manual form leaves them, with their coordinates still kept on the form.
 *
 * PROVIDER
 * --------
 * `REVERSE_GEOCODING_PROVIDER=off` (default) calls nobody. `nominatim` calls a
 * Nominatim API — https://nominatim.org/release-docs/latest/api/Reverse/ —
 * `GET /reverse?format=jsonv2&lat=..&lon=..&addressdetails=1`, which needs no
 * key. The public OpenStreetMap instance asks for an identifying User-Agent and
 * at most one request a second, so this sends one and spaces its calls.
 *
 * PRIVACY: coordinates are never logged. They go to the configured provider
 * and nowhere else; the customer chose to share them by pressing the button.
 */

export const DEFAULT_NOMINATIM_URL = 'https://nominatim.openstreetmap.org';
const TIMEOUT_MS = 6000;
const MIN_GAP_MS = 1000;
const CACHE_LIMIT = 500;

export const UNRESOLVED_REASONS = Object.freeze({
  NOT_CONFIGURED: 'NOT_CONFIGURED',
  NOT_FOUND: 'NOT_FOUND',
  UNAVAILABLE: 'UNAVAILABLE',
});

const clean = (value, max) => {
  if (typeof value !== 'string') return '';
  return value.replace(/\s+/g, ' ').trim().slice(0, max);
};

/** The first non-empty value, and only once: "Chennai, Chennai" is one place. */
const firstOf = (address, keys) => keys.map((key) => clean(address[key], 100)).find(Boolean) ?? '';

/**
 * Nominatim's `address` block → this app's address fields.
 * Only what it actually returned; a field it did not know stays '' for the
 * customer to fill. An Indian PIN is used only when it is a valid 6-digit one.
 */
export function mapNominatimAddress(address = {}) {
  const street = [clean(address.house_number, 40), clean(address.road, 150)].filter(Boolean).join(' ');
  const locality = firstOf(address, ['neighbourhood', 'suburb', 'quarter', 'hamlet', 'city_district']);
  const city = firstOf(address, ['city', 'town', 'village', 'municipality', 'county', 'state_district']);
  const area = [locality, clean(address.suburb, 100)]
    .filter((part, index, all) => part && all.indexOf(part) === index && part !== street && part !== city);

  const line1 = clean(street || area.shift() || '', 200);
  const line2 = clean(area.join(', '), 200);
  const postcode = clean(address.postcode, 20).replace(/\s+/g, '');

  return {
    line1,
    line2,
    city: clean(city, 100),
    state: clean(address.state, 100),
    pincode: /^[1-9][0-9]{5}$/.test(postcode) ? postcode : '',
    country: clean(address.country, 100),
  };
}

export function createReverseGeocoder({
  provider = 'off',
  baseUrl = DEFAULT_NOMINATIM_URL,
  userAgent = 'Marketplace-AddressLookup/1.0',
  fetchImpl = (...args) => globalThis.fetch(...args),
  timeoutMs = TIMEOUT_MS,
  minGapMs = MIN_GAP_MS,
  now = () => Date.now(),
  sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
} = {}) {
  const cache = new Map();
  let queue = Promise.resolve();
  let lastCallAt = Number.NEGATIVE_INFINITY;

  /** One call at a time, at least `minGapMs` apart — the provider's own rule. */
  const spaced = (task) => {
    const run = queue.then(async () => {
      const wait = lastCallAt + minGapMs - now();
      if (wait > 0) await sleep(wait);
      lastCallAt = now();
      return task();
    });
    queue = run.catch(() => {});
    return run;
  };

  async function callNominatim(latitude, longitude) {
    const url = new URL('reverse', `${baseUrl.replace(/\/+$/, '')}/`);
    url.search = new URLSearchParams({
      format: 'jsonv2',
      lat: String(latitude),
      lon: String(longitude),
      addressdetails: '1',
      zoom: '18',
      'accept-language': 'en',
    }).toString();

    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers: { Accept: 'application/json', 'User-Agent': userAgent },
        signal: controller.signal,
      });
      if (!response.ok) {
        logger.warn('Reverse geocoding provider refused the request', { status: response.status });
        return { resolved: false, reason: UNRESOLVED_REASONS.UNAVAILABLE };
      }
      const body = await response.json().catch(() => null);
      if (!body || body.error || !body.address) {
        return { resolved: false, reason: UNRESOLVED_REASONS.NOT_FOUND };
      }
      const address = mapNominatimAddress(body.address);
      if (!address.line1 && !address.city && !address.state && !address.pincode) {
        return { resolved: false, reason: UNRESOLVED_REASONS.NOT_FOUND };
      }
      return { resolved: true, address };
    } catch (error) {
      logger.warn('Reverse geocoding provider could not be reached', {
        reason: error?.name === 'AbortError' ? 'timeout' : 'network',
      });
      return { resolved: false, reason: UNRESOLVED_REASONS.UNAVAILABLE };
    } finally {
      clearTimeout(timer);
    }
  }

  return {
    get enabled() {
      return provider === 'nominatim';
    },

    async reverseGeocode({ latitude, longitude }) {
      if (provider !== 'nominatim') return { resolved: false, reason: UNRESOLVED_REASONS.NOT_CONFIGURED };

      // ~11 m of rounding: the same doorstep, so the same answer.
      const key = `${latitude.toFixed(4)},${longitude.toFixed(4)}`;
      if (cache.has(key)) return cache.get(key);

      const result = await spaced(() => callNominatim(latitude, longitude));
      // An outage is not remembered: the next press tries again.
      if (result.reason !== UNRESOLVED_REASONS.UNAVAILABLE) {
        if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value);
        cache.set(key, result);
      }
      return result;
    },
  };
}

let geocoder = createReverseGeocoder({
  provider: env.REVERSE_GEOCODING_PROVIDER,
  baseUrl: env.REVERSE_GEOCODING_URL || DEFAULT_NOMINATIM_URL,
  userAgent: `Marketplace-AddressLookup/1.0 (+${env.appUrl})`,
});

export function reverseGeocode(coordinates) {
  return geocoder.reverseGeocode(coordinates);
}

/** Tests only: swap the configured geocoder for one built with `createReverseGeocoder`. */
export function replaceReverseGeocoderForTests(replacement) {
  if (!env.isTest) throw new Error('replaceReverseGeocoderForTests is for the test suite only');
  const previous = geocoder;
  geocoder = replacement;
  return () => {
    geocoder = previous;
  };
}
