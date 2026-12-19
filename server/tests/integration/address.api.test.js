import { describe, it, expect } from 'vitest';
import mongoose from 'mongoose';
import { api, authed, registerAndLogin } from '../helpers/api.js';
import { addressInput } from '../helpers/factories.js';

/**
 * /api/v1/customer/addresses — HTTP surface.
 *
 * Drives the real app through the real middleware chain. A service spec proves
 * the logic; this proves the ROUTE is wired: authenticate present, permission
 * guard present, ownership guard present, validation present, envelope correct.
 */

const BASE = '/api/v1/customer/addresses';

describe('authentication', () => {
  it('rejects every route without a token', async () => {
    const id = new mongoose.Types.ObjectId().toString();

    for (const [method, url] of [
      ['get', BASE],
      ['post', BASE],
      ['get', `${BASE}/${id}`],
      ['patch', `${BASE}/${id}`],
      ['delete', `${BASE}/${id}`],
      ['patch', `${BASE}/${id}/default`],
    ]) {
      const res = await api()[method](url).send({});
      expect(res.status, `${method.toUpperCase()} ${url}`).toBe(401);
      expect(res.body.success).toBe(false);
    }
  });

  it('rejects a malformed token', async () => {
    const res = await api().get(BASE).set('Authorization', 'Bearer not-a-real-token');
    expect(res.status).toBe(401);
    expect(res.body.code).toBe('TOKEN_INVALID');
  });
});

describe('POST / — create', () => {
  it('creates an address and returns 201 in the success envelope', async () => {
    const { token } = await registerAndLogin();

    const res = await authed(token).post(BASE).send(addressInput());

    expect(res.status).toBe(201);
    expect(res.body.success).toBe(true);
    expect(res.body.data.address.city).toBe('Chennai');
    expect(res.body.data.address.isDefault).toBe(true);
    expect(res.body.data.address.singleLine).toContain('Chennai');
  });

  it('never leaks the owner id to the client', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).post(BASE).send(addressInput());

    expect(res.body.data.address.user).toBeUndefined();
    expect(res.body.data.address._id).toBeUndefined();
    expect(typeof res.body.data.address.id).toBe('string');
  });

  it('rejects a missing required field with 422 and names it', async () => {
    const { token } = await registerAndLogin();
    const { recipientName: _omitted, ...incomplete } = addressInput();

    const res = await authed(token).post(BASE).send(incomplete);

    expect(res.status).toBe(422);
    expect(res.body.code).toBe('VALIDATION_ERROR');
    expect(res.body.errors.some((e) => e.field === 'body.recipientName')).toBe(true);
  });

  it('rejects a bad PIN code', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).post(BASE).send(addressInput({ pincode: '12' }));

    expect(res.status).toBe(422);
    expect(res.body.errors.some((e) => e.field === 'body.pincode')).toBe(true);
  });

  it('rejects a bad phone number', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).post(BASE).send(addressInput({ recipientPhone: 'abc' }));

    expect(res.status).toBe(422);
  });

  it('strips unknown fields rather than persisting them', async () => {
    const { token } = await registerAndLogin();

    const res = await authed(token)
      .post(BASE)
      .send({ ...addressInput(), isAdmin: true, user: new mongoose.Types.ObjectId().toString() });

    expect(res.status).toBe(201);
    expect(res.body.data.address.isAdmin).toBeUndefined();

    // The client-supplied `user` must not have reassigned ownership (rule 11).
    const list = await authed(token).get(BASE);
    expect(list.body.data.addresses).toHaveLength(1);
  });
});

describe('GET / — list', () => {
  it('returns only the caller’s addresses', async () => {
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();

    await authed(alice.token).post(BASE).send(addressInput({ label: 'Alice home' }));
    await authed(bob.token).post(BASE).send(addressInput({ label: 'Bob home' }));

    const res = await authed(alice.token).get(BASE);

    expect(res.status).toBe(200);
    expect(res.body.data.addresses).toHaveLength(1);
    expect(res.body.data.addresses[0].label).toBe('Alice home');
  });

  it('reports the cap so the UI can disable the add button', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).get(BASE);
    expect(typeof res.body.data.maxAllowed).toBe('number');
  });
});

describe('cross-customer isolation (§33, rule 8)', () => {
  it('404s when reading another customer’s address', async () => {
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();

    const created = await authed(bob.token).post(BASE).send(addressInput());
    const bobsId = created.body.data.address.id;

    const res = await authed(alice.token).get(`${BASE}/${bobsId}`);
    expect(res.status).toBe(404);
  });

  it('404s identically for a foreign id and a nonexistent id', async () => {
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();

    const created = await authed(bob.token).post(BASE).send(addressInput());
    const foreign = await authed(alice.token).get(`${BASE}/${created.body.data.address.id}`);
    const missing = await authed(alice.token).get(
      `${BASE}/${new mongoose.Types.ObjectId().toString()}`,
    );

    // Indistinguishable, so a competitor cannot probe for valid ids.
    expect(foreign.status).toBe(missing.status);
    expect(foreign.body.message).toBe(missing.body.message);
  });

  it('404s when updating another customer’s address, and does not write', async () => {
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();

    const created = await authed(bob.token).post(BASE).send(addressInput());
    const bobsId = created.body.data.address.id;

    const res = await authed(alice.token).patch(`${BASE}/${bobsId}`).send({ city: 'Hijacked' });
    expect(res.status).toBe(404);

    const check = await authed(bob.token).get(`${BASE}/${bobsId}`);
    expect(check.body.data.address.city).toBe('Chennai');
  });

  it('404s when deleting another customer’s address', async () => {
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();

    const created = await authed(bob.token).post(BASE).send(addressInput());
    const res = await authed(alice.token).delete(`${BASE}/${created.body.data.address.id}`);

    expect(res.status).toBe(404);
    expect((await authed(bob.token).get(BASE)).body.data.addresses).toHaveLength(1);
  });

  it('404s when promoting another customer’s address to default', async () => {
    const alice = await registerAndLogin();
    const bob = await registerAndLogin();

    const created = await authed(bob.token).post(BASE).send(addressInput());
    const res = await authed(alice.token).patch(
      `${BASE}/${created.body.data.address.id}/default`,
    );

    expect(res.status).toBe(404);
  });

  it('rejects a malformed id without touching the database', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).get(`${BASE}/not-an-object-id`);
    expect([404, 422]).toContain(res.status);
  });
});

describe('PATCH /:id — update', () => {
  it('updates and echoes the new value', async () => {
    const { token } = await registerAndLogin();
    const created = await authed(token).post(BASE).send(addressInput());

    const res = await authed(token)
      .patch(`${BASE}/${created.body.data.address.id}`)
      .send({ city: 'Coimbatore' });

    expect(res.status).toBe(200);
    expect(res.body.data.address.city).toBe('Coimbatore');
  });

  it('rejects an empty patch', async () => {
    const { token } = await registerAndLogin();
    const created = await authed(token).post(BASE).send(addressInput());

    const res = await authed(token).patch(`${BASE}/${created.body.data.address.id}`).send({});
    expect(res.status).toBe(422);
  });
});

describe('PATCH /:id/default and DELETE /:id', () => {
  it('moves the default between addresses', async () => {
    const { token } = await registerAndLogin();
    const first = await authed(token).post(BASE).send(addressInput({ label: 'One' }));
    const second = await authed(token).post(BASE).send(addressInput({ label: 'Two' }));

    expect(first.body.data.address.isDefault).toBe(true);
    expect(second.body.data.address.isDefault).toBe(false);

    const res = await authed(token).patch(`${BASE}/${second.body.data.address.id}/default`);
    expect(res.status).toBe(200);

    const list = await authed(token).get(BASE);
    const defaults = list.body.data.addresses.filter((a) => a.isDefault);
    expect(defaults).toHaveLength(1);
    expect(defaults[0].label).toBe('Two');
    // Default first in the listing, so the UI needs no client-side sort.
    expect(list.body.data.addresses[0].label).toBe('Two');
  });

  it('deletes and promotes a successor', async () => {
    const { token } = await registerAndLogin();
    const first = await authed(token).post(BASE).send(addressInput({ label: 'One' }));
    const second = await authed(token).post(BASE).send(addressInput({ label: 'Two' }));

    const res = await authed(token).delete(`${BASE}/${first.body.data.address.id}`);

    expect(res.status).toBe(200);
    expect(res.body.data.promotedDefaultId).toBe(second.body.data.address.id);

    const list = await authed(token).get(BASE);
    expect(list.body.data.addresses).toHaveLength(1);
    expect(list.body.data.addresses[0].isDefault).toBe(true);
  });

  it('404s on a second delete of the same address', async () => {
    const { token } = await registerAndLogin();
    const created = await authed(token).post(BASE).send(addressInput());

    await authed(token).delete(`${BASE}/${created.body.data.address.id}`);
    const again = await authed(token).delete(`${BASE}/${created.body.data.address.id}`);

    // Soft-deleted is gone as far as the owner is concerned.
    expect(again.status).toBe(404);
  });
});

describe('mongo operator injection is neutralised', () => {
  it('strips $-prefixed keys from the body', async () => {
    const { token } = await registerAndLogin();

    const res = await authed(token)
      .post(BASE)
      .send({ ...addressInput(), $where: 'this.user', city: { $ne: null } });

    // `city` becomes an empty object once $ne is stripped, so validation
    // rejects it rather than an operator reaching the query layer.
    expect([201, 422]).toContain(res.status);
    if (res.status === 201) expect(typeof res.body.data.address.city).toBe('string');
  });
});

/* ------------------------------------------------------------------------ *
 * Phone, country and state, as the website and the app enforce them
 * ------------------------------------------------------------------------ */
describe('phone number, country and state', () => {
  const errorOn = (res, field) => res.body.errors?.find((e) => e.field === field)?.message;

  it('accepts a 10-digit phone, and stores the 10 digits', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).post(BASE).send(addressInput({ recipientPhone: '9876543210' }));
    expect(res.status).toBe(201);
    expect(res.body.data.address.recipientPhone).toBe('9876543210');
  });

  it('rejects 9 digits, 11 or more digits, letters and symbols', async () => {
    const { token } = await registerAndLogin();
    for (const recipientPhone of ['987654321', '98765432101', '987654321012345', '98765abcde', '98765-4321!', '']) {
      const res = await authed(token).post(BASE).send(addressInput({ recipientPhone }));
      expect(res.status, recipientPhone).toBe(422);
      expect(errorOn(res, 'body.recipientPhone'), recipientPhone).toBeTruthy();
    }
    const short = await authed(token).post(BASE).send(addressInput({ recipientPhone: '987654321' }));
    expect(errorOn(short, 'body.recipientPhone')).toBe('Phone number must be exactly 10 digits');
  });

  it('takes a state only from the country’s list, saved by its official name', async () => {
    const { token } = await registerAndLogin();
    const ok = await authed(token).post(BASE).send(addressInput({ state: 'tamil  nadu', country: 'india' }));
    expect(ok.status).toBe(201);
    expect(ok.body.data.address.state).toBe('Tamil Nadu');
    expect(ok.body.data.address.country).toBe('India');

    const ut = await authed(token).post(BASE).send(addressInput({ state: 'Puducherry' }));
    expect(ut.status).toBe(201);

    const made = await authed(token).post(BASE).send(addressInput({ state: 'Atlantis' }));
    expect(made.status).toBe(422);
    expect(errorOn(made, 'body.state')).toBe('Choose a state in India from the list');
  });

  it('rejects a country that is not offered, and requires one', async () => {
    const { token } = await registerAndLogin();
    const other = await authed(token).post(BASE).send(addressInput({ country: 'Narnia' }));
    expect(other.status).toBe(422);
    expect(errorOn(other, 'body.country')).toBe('Choose a country from the list');

    const blank = await authed(token).post(BASE).send(addressInput({ country: '' }));
    expect(blank.status).toBe(422);
    expect(errorOn(blank, 'body.country')).toBe('Country is required');
  });

  it('names every empty required field, and leaves label, line 2 and landmark optional', async () => {
    const { token } = await registerAndLogin();
    const res = await authed(token).post(BASE).send({
      recipientName: '', recipientPhone: '', line1: '', city: '', state: '', pincode: '',
    });
    expect(res.status).toBe(422);
    for (const field of ['recipientName', 'recipientPhone', 'line1', 'city', 'state', 'pincode']) {
      expect(errorOn(res, `body.${field}`), field).toBeTruthy();
    }

    const minimal = await authed(token).post(BASE).send({
      ...addressInput(), label: '', line2: '', landmark: '',
    });
    expect(minimal.status).toBe(201);
  });

  it('checks an edited state against the saved country, and a new country needs a state', async () => {
    const { token } = await registerAndLogin();
    const created = await authed(token).post(BASE).send(addressInput());
    const id = created.body.data.address.id;

    const bad = await authed(token).patch(`${BASE}/${id}`).send({ state: 'Atlantis' });
    expect(bad.status).toBe(422);
    expect(errorOn(bad, 'body.state')).toBe('Choose a state in India from the list');

    const good = await authed(token).patch(`${BASE}/${id}`).send({ state: 'kerala' });
    expect(good.status).toBe(200);
    expect(good.body.data.address.state).toBe('Kerala');

    const countryOnly = await authed(token).patch(`${BASE}/${id}`).send({ country: 'India' });
    expect(countryOnly.status).toBe(422);
    expect(errorOn(countryOnly, 'body.state')).toBe('Choose a state in India');

    const badPhone = await authed(token).patch(`${BASE}/${id}`).send({ recipientPhone: '12345' });
    expect(badPhone.status).toBe(422);
  });
});
