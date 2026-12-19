import { describe, it, expect, afterEach, vi } from 'vitest';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { addressInput } from '../helpers/factories.js';
import {
  createReverseGeocoder,
  mapNominatimAddress,
  replaceReverseGeocoderForTests,
} from '../../src/services/geocoding/reverseGeocode.service.js';

/**
 * "Use current location" on the address form, server side:
 *   - an address may carry the coordinates the customer chose to keep, and is
 *     saved exactly as before without them;
 *   - GET /customer/addresses/reverse-geocode turns coordinates into a DRAFT
 *     address — it saves nothing, and never fails the customer: an unresolved
 *     lookup answers 200 with `resolved: false` and keeps the coordinates.
 *
 * No real geocoding provider is called: a fake `fetch` stands in for the
 * documented Nominatim /reverse response.
 */

const BASE = '/api/v1/customer/addresses';
const CHENNAI = { latitude: 13.0827, longitude: 80.2707 };

/** A documented Nominatim jsonv2 /reverse response. */
const nominatimBody = {
  place_id: 1,
  lat: '13.0827',
  lon: '80.2707',
  display_name: '12, Anna Salai, Teynampet, Chennai, Tamil Nadu, 600018, India',
  address: {
    house_number: '12',
    road: 'Anna Salai',
    suburb: 'Teynampet',
    city: 'Chennai',
    state_district: 'Chennai',
    state: 'Tamil Nadu',
    postcode: '600018',
    country: 'India',
    country_code: 'in',
  },
};

function jsonResponse(status, body) {
  return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
}

let restore = null;
afterEach(() => {
  restore?.();
  restore = null;
});

function withGeocoder(options) {
  const fetchImpl = options.fetchImpl ?? vi.fn(async () => jsonResponse(200, nominatimBody));
  restore = replaceReverseGeocoderForTests(
    createReverseGeocoder({ provider: 'nominatim', minGapMs: 0, ...options, fetchImpl }),
  );
  return fetchImpl;
}

describe('saving an address with and without a location', () => {
  it('a manual address is saved exactly as before, with no location', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).post(BASE).send(addressInput());

    expect(res.status).toBe(201);
    expect(res.body.data.address.location).toBeNull();
    expect(res.body.data.address.isDefault).toBe(true);
  });

  it('keeps the coordinates the customer chose to keep, and lists them back', async () => {
    const { token } = await registerAndLogin();
    const created = await authed(token).post(BASE).send(addressInput({ location: CHENNAI }));

    expect(created.status).toBe(201);
    expect(created.body.data.address.location).toEqual(CHENNAI);

    const list = await authed(token).get(BASE);
    expect(list.body.data.addresses[0].location).toEqual(CHENNAI);
  });

  it('refuses coordinates out of range or of the wrong shape', async () => {
    const { token } = await registerAndLogin();
    for (const location of [
      { latitude: 91, longitude: 80 },
      { latitude: 13, longitude: -181 },
      { latitude: '13', longitude: 80 },
      { latitude: 13 },
      { latitude: 13, longitude: 80, accuracy: 5 },
    ]) {
      const res = await authed(token).post(BASE).send(addressInput({ location }));
      expect(res.status, JSON.stringify(location)).toBe(422);
    }
  });

  it('an edit can remove the location, and an edit that does not mention it keeps it', async () => {
    const { token } = await registerAndLogin();
    const created = await authed(token).post(BASE).send(addressInput({ location: CHENNAI }));
    const id = created.body.data.address.id;

    const renamed = await authed(token).patch(`${BASE}/${id}`).send({ line1: '14 Example Street' });
    expect(renamed.status).toBe(200);
    expect(renamed.body.data.address.location).toEqual(CHENNAI);

    const cleared = await authed(token).patch(`${BASE}/${id}`).send({ location: null });
    expect(cleared.status).toBe(200);
    expect(cleared.body.data.address.location).toBeNull();
  });

  it('the default rules are unchanged: the first address is default, the second is not', async () => {
    const { token } = await registerAndLogin();
    await authed(token).post(BASE).send(addressInput());
    const second = await authed(token).post(BASE).send(addressInput({ location: CHENNAI, line1: '2 Other Road' }));

    expect(second.body.data.address.isDefault).toBe(false);
    const list = await authed(token).get(BASE);
    expect(list.body.data.addresses.filter((address) => address.isDefault)).toHaveLength(1);
  });
});

describe('GET /reverse-geocode', () => {
  it('needs a signed-in customer', async () => {
    const res = await api().get(`${BASE}/reverse-geocode?lat=13.08&lng=80.27`);
    expect(res.status).toBe(401);
  });

  it('validates the coordinates', async () => {
    const { token } = await registerAndLogin();
    for (const query of ['', '?lat=13', '?lat=abc&lng=80', '?lat=95&lng=80', '?lat=13&lng=200']) {
      const res = await authed(token).get(`${BASE}/reverse-geocode${query}`);
      expect(res.status, query).toBe(422);
    }
  });

  it('switched off (the default): answers unresolved, keeps the coordinates, calls nobody', async () => {
    const fetchSpy = vi.spyOn(globalThis, 'fetch');
    const { token } = await registerAndLogin();
    const res = await authed(token).get(`${BASE}/reverse-geocode?lat=13.0827&lng=80.2707`);

    expect(res.status).toBe(200);
    expect(res.body.data).toEqual({
      resolved: false,
      reason: 'NOT_CONFIGURED',
      address: null,
      location: CHENNAI,
    });
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
  });

  it('resolved: returns a draft address and saves nothing', async () => {
    const fetchImpl = withGeocoder({});
    const { token } = await registerAndLogin();
    const res = await authed(token).get(`${BASE}/reverse-geocode?lat=13.0827&lng=80.2707`);

    expect(res.status).toBe(200);
    expect(res.body.data.resolved).toBe(true);
    expect(res.body.data.address).toEqual({
      line1: '12 Anna Salai',
      line2: 'Teynampet',
      city: 'Chennai',
      state: 'Tamil Nadu',
      pincode: '600018',
      country: 'India',
    });
    expect(res.body.data.location).toEqual(CHENNAI);

    // The documented request: GET /reverse, jsonv2, with an identifying User-Agent.
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url.pathname).toBe('/reverse');
    expect(url.searchParams.get('format')).toBe('jsonv2');
    expect(url.searchParams.get('lat')).toBe('13.0827');
    expect(url.searchParams.get('lon')).toBe('80.2707');
    expect(url.searchParams.get('addressdetails')).toBe('1');
    expect(init.headers['User-Agent']).toMatch(/AddressLookup/);

    const list = await authed(token).get(BASE);
    expect(list.body.data.addresses).toHaveLength(0);
  });

  it('nothing found at that spot: unresolved NOT_FOUND, coordinates kept', async () => {
    withGeocoder({ fetchImpl: vi.fn(async () => jsonResponse(200, { error: 'Unable to geocode' })) });
    const { token } = await registerAndLogin();
    const res = await authed(token).get(`${BASE}/reverse-geocode?lat=10.5&lng=72.5`);

    expect(res.status).toBe(200);
    expect(res.body.data).toMatchObject({ resolved: false, reason: 'NOT_FOUND', address: null });
    expect(res.body.data.location).toEqual({ latitude: 10.5, longitude: 72.5 });
  });

  it('provider down, refusing, or too slow: unresolved UNAVAILABLE, never a 5xx', async () => {
    const { token } = await registerAndLogin();
    const failures = [
      vi.fn(async () => jsonResponse(503, {})),
      vi.fn(async () => jsonResponse(429, {})),
      vi.fn(async () => {
        throw new TypeError('fetch failed');
      }),
      vi.fn(
        (_url, { signal }) =>
          new Promise((_resolve, reject) => {
            signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
          }),
      ),
    ];
    for (const [index, fetchImpl] of failures.entries()) {
      withGeocoder({ fetchImpl, timeoutMs: 50 });
      const res = await authed(token).get(`${BASE}/reverse-geocode?lat=13.${index}&lng=80.27`);
      expect(res.status, `failure ${index}`).toBe(200);
      expect(res.body.data.resolved).toBe(false);
      expect(res.body.data.reason).toBe('UNAVAILABLE');
      restore();
      restore = null;
    }
  });
});

describe('the reverse geocoder itself', () => {
  it('maps only what the provider returned, and drops a PIN that is not a valid Indian one', () => {
    expect(mapNominatimAddress({ village: 'Kodaikanal', state: 'Tamil Nadu', postcode: '6241 01', country: 'India' })).toEqual({
      line1: '',
      line2: '',
      city: 'Kodaikanal',
      state: 'Tamil Nadu',
      pincode: '624101',
      country: 'India',
    });
    expect(mapNominatimAddress({ road: 'Baker Street', city: 'London', postcode: 'NW1 6XE' }).pincode).toBe('');
    expect(mapNominatimAddress({ neighbourhood: 'T Nagar', city: 'Chennai' })).toMatchObject({ line1: 'T Nagar', city: 'Chennai' });
  });

  it('remembers an answer for the same spot, but not an outage', async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse(503, {}))
      .mockResolvedValue(jsonResponse(200, nominatimBody));
    const geocoder = createReverseGeocoder({ provider: 'nominatim', minGapMs: 0, fetchImpl });

    expect((await geocoder.reverseGeocode(CHENNAI)).reason).toBe('UNAVAILABLE');
    expect((await geocoder.reverseGeocode(CHENNAI)).resolved).toBe(true);
    expect((await geocoder.reverseGeocode({ latitude: 13.08271, longitude: 80.27069 })).resolved).toBe(true);
    expect(fetchImpl).toHaveBeenCalledTimes(2);
  });

  it('spaces its calls at least a second apart, as the public provider requires', async () => {
    let clock = 0;
    const waits = [];
    const geocoder = createReverseGeocoder({
      provider: 'nominatim',
      fetchImpl: vi.fn(async () => jsonResponse(200, nominatimBody)),
      now: () => clock,
      sleep: async (ms) => {
        waits.push(ms);
        clock += ms;
      },
    });

    await geocoder.reverseGeocode({ latitude: 1, longitude: 1 });
    clock += 200;
    await geocoder.reverseGeocode({ latitude: 2, longitude: 2 });
    expect(waits).toEqual([800]);
  });

  it('switched off, it never calls anything', async () => {
    const fetchImpl = vi.fn();
    const geocoder = createReverseGeocoder({ provider: 'off', fetchImpl });
    expect(await geocoder.reverseGeocode(CHENNAI)).toEqual({ resolved: false, reason: 'NOT_CONFIGURED' });
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
