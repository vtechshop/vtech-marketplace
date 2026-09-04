import { describe, it, expect } from 'vitest';
import { readFile, readdir } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { authed, registerAndLogin } from '../helpers/api.js';
import { makeSeller } from '../helpers/factories.js';
import { ROLES } from '../../src/constants/roles.js';
import SellerDocument from '../../src/models/SellerDocument.js';

/**
 * ==========================================================================
 *  PHASE O — STRUCTURAL INVARIANTS
 * ==========================================================================
 *
 * Two kinds of rule live here.
 *
 * The first are properties of the SOURCE that no runtime test can observe,
 * because the failure they describe is a race that a test would have to be
 * lucky to hit. "No domain event is emitted before its transaction commits" is
 * one: get it wrong and the system works perfectly except when a commit is
 * retried or aborted, at which point a notification describes an order that
 * does not exist, or a commission is created for a sale that rolled back.
 * Phase G already had one bug of exactly this shape. Reading the source is the
 * only way to prove the property holds everywhere rather than in the paths a
 * spec happened to exercise.
 *
 * The second are runtime boundaries that are easy to state and easy to
 * regress — a private document must never be reachable by anyone but its owner.
 */

const SERVICES = fileURLToPath(new URL('../../src/services/', import.meta.url));

/** The body of every `withTransaction(...)` call in a file, by brace matching. */
function transactionBodies(source) {
  const bodies = [];
  const marker = /withTransaction\(/g;
  let match;

  while ((match = marker.exec(source)) !== null) {
    let depth = 0;
    let end = match.end;
    for (let i = match.index + match[0].length - 1; i < source.length; i += 1) {
      if (source[i] === '(') depth += 1;
      else if (source[i] === ')') {
        depth -= 1;
        if (depth === 0) {
          end = i;
          break;
        }
      }
    }
    bodies.push({
      body: source.slice(match.index, end),
      line: source.slice(0, match.index).split('\n').length,
    });
  }

  return bodies;
}

describe('O13 — no side effect escapes before its transaction commits', () => {
  it('emits no domain event from inside a transaction callback', async () => {
    /**
     * `session.withTransaction` RETRIES its callback on a transient error, and
     * aborts it on failure. An event emitted inside therefore fires once per
     * ATTEMPT and fires even when the attempt is rolled back — so a subscriber
     * can create a commission, a settlement entry or a notification for a sale
     * that never happened, or create three for a sale that happened once.
     *
     * Every emit must sit AFTER the commit. This walks the source because the
     * failure only appears under retry, which a test cannot reliably provoke.
     */
    const files = (await readdir(SERVICES)).filter((name) => name.endsWith('.js'));
    const offenders = [];

    for (const name of files) {
      const source = await readFile(path.join(SERVICES, name), 'utf8');
      for (const { body, line } of transactionBodies(source)) {
        if (/(?<![\w.])(await\s+)?emit\(/.test(body)) {
          offenders.push(`${name}:${line}`);
        }
      }
    }

    expect(offenders, `events emitted inside a transaction: ${offenders.join(', ')}`).toEqual([]);
  });

  it('makes no provider or network call from inside a transaction callback', async () => {
    /**
     * A Mongo transaction holds locks for its whole duration. An HTTP call to a
     * payment or payout provider inside one couples the lock's lifetime to a
     * third party's latency — and to their timeouts, which are measured in tens
     * of seconds. It is also unrollbackable: the money moves, the transaction
     * aborts, and the two disagree for ever.
     */
    const files = (await readdir(SERVICES)).filter((name) => name.endsWith('.js'));
    const offenders = [];

    // `provider.name` is a property read and is not a call.
    const CALLS = /\b(fetch|axios)\s*\(|provider\.(create|capture|refund|transfer|send|verify)\s*\(/;

    for (const name of files) {
      const source = await readFile(path.join(SERVICES, name), 'utf8');
      for (const { body, line } of transactionBodies(source)) {
        if (CALLS.test(body)) offenders.push(`${name}:${line}`);
      }
    }

    expect(offenders, `network calls inside a transaction: ${offenders.join(', ')}`).toEqual([]);
  });

  it('guards every atomic order-status transition on the state it came from', async () => {
    /**
     * `Order.updateOne({ _id, status: FROM }, { $set: { status: TO } })` is the
     * concurrency-safe form: two callers race, one matches, one does not. Drop
     * the `status: FROM` from the filter and both win — the order walks two
     * transitions at once and the history records a sequence that never
     * happened.
     */
    const dirs = [SERVICES, fileURLToPath(new URL('../../src/modules/', import.meta.url))];
    const offenders = [];

    const walk = async (dir) => {
      const entries = await readdir(dir, { withFileTypes: true });
      for (const entry of entries) {
        const full = path.join(dir, entry.name);
        if (entry.isDirectory()) {
          await walk(full);
          continue;
        }
        if (!entry.name.endsWith('.js')) continue;

        const source = await readFile(full, 'utf8');
        const pattern = /Order\.updateOne\(\s*\{([^}]*)\}\s*,\s*\{\s*\$set:\s*\{([\s\S]{0,400}?)\}/g;
        let match;
        while ((match = pattern.exec(source)) !== null) {
          const [, filter, setter] = match;
          if (!/(?<!payment)status:/.test(setter)) continue;
          if (!/status:/.test(filter)) {
            offenders.push(`${entry.name}:${source.slice(0, match.index).split('\n').length}`);
          }
        }
      }
    };

    await walk(dirs[0]);
    await walk(dirs[1]);

    expect(offenders, `unguarded status writes: ${offenders.join(', ')}`).toEqual([]);
  });
});

describe('O11 — private documents stay private', () => {
  it('refuses a signed link for another seller’s document', async () => {
    const ownerAccount = await registerAndLogin({ role: ROLES.VENDOR });
    const { seller: owner } = await makeSeller({ user: { _id: ownerAccount.user.id } });

    const document = await SellerDocument.create({
      seller: owner._id,
      uploadedBy: ownerAccount.user.id,
      type: 'GST_CERTIFICATE',
      storage: { publicId: 'marketplace/sellers/documents/private-asset', originalFilename: 'gst.png', visibility: 'PRIVATE' },
    });

    const intruderAccount = await registerAndLogin({ role: ROLES.VENDOR });
    await makeSeller({ user: { _id: intruderAccount.user.id } });

    const res = await authed(intruderAccount.token).get(
      `/api/v1/vendor/documents/${document._id}/link`,
    );

    // 404, never 403 — confirming the document exists is itself a disclosure.
    expect(res.status).toBe(404);
    expect(JSON.stringify(res.body)).not.toContain('private-asset');
  });

  it('never puts a private asset URL in a document listing', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    const { seller } = await makeSeller({ user: { _id: account.user.id } });

    await SellerDocument.create({
      seller: seller._id,
      uploadedBy: account.user.id,
      type: 'GST_CERTIFICATE',
      storage: { publicId: 'marketplace/sellers/documents/listed-asset', originalFilename: 'gst.png', visibility: 'PRIVATE' },
    });

    const res = await authed(account.token).get('/api/v1/vendor/documents');
    expect(res.status).toBe(200);

    /**
     * A signed URL is minted per request, AFTER an ownership check — never
     * attached to a list. Putting one in a listing hands out access to every
     * row the caller can see, for as long as the signature lives.
     */
    const serialised = JSON.stringify(res.body);
    expect(serialised).not.toContain('cloudinary.com');
    expect(serialised).not.toMatch(/https?:\/\/[^"]*listed-asset/);
  });

  it('refuses an unauthenticated request for a document link', async () => {
    const account = await registerAndLogin({ role: ROLES.VENDOR });
    const { seller } = await makeSeller({ user: { _id: account.user.id } });

    const document = await SellerDocument.create({
      seller: seller._id,
      uploadedBy: account.user.id,
      type: 'PAN_CARD',
      storage: { publicId: 'marketplace/sellers/documents/anon-probe', originalFilename: 'pan.png', visibility: 'PRIVATE' },
    });

    const { api } = await import('../helpers/api.js');
    const res = await api().get(`/api/v1/vendor/documents/${document._id}/link`);
    expect(res.status).toBe(401);
  });
});

/* ========================================================================== *
 * RC5 — the one endpoint an operator must schedule
 * ========================================================================== */

describe('RC5 — the notification sweep endpoint is exactly where the docs say', () => {
  /**
   * `docs/RELEASE_READINESS.md` tells an operator to point a cron at this path.
   * If the route moves, the cron does not fail loudly — it 404s on a schedule
   * while the platform quietly stops sending email and every delivery row sits
   * in PENDING. Nobody notices until somebody asks why they never got their
   * order confirmation.
   *
   * That already happened once: the path was documented as
   * `/admin/notifications/process-due`, which has never existed. These specs
   * pin the real one so the document and the router cannot drift apart again.
   */
  const PATH = '/api/v1/admin/notification-deliveries/process';

  async function adminToken() {
    const account = await registerAndLogin({ role: ROLES.CUSTOMER });
    const User = (await import('../../src/models/User.js')).default;
    await User.updateOne({ _id: account.user.id }, { $set: { roles: [ROLES.ADMIN] } });
    const login = await (await import('../helpers/api.js')).api()
      .post('/api/v1/auth/login')
      .send({ email: account.email, password: account.password });
    return login.body.data.accessToken;
  }

  it('answers at the documented path', async () => {
    const res = await authed(await adminToken()).post(PATH).send({ limit: 10 });
    expect(res.status).toBe(200);
  });

  it('is named in RELEASE_READINESS.md, verbatim', async () => {
    const doc = await readFile(new URL('../../../docs/RELEASE_READINESS.md', import.meta.url), 'utf8');
    expect(doc).toContain(PATH);
  });

  it('refuses an unauthenticated caller', async () => {
    const { api } = await import('../helpers/api.js');
    expect((await api().post(PATH).send({ limit: 10 })).status).toBe(401);
  });

  it('refuses an authenticated caller without NOTIFICATION_MANAGE', async () => {
    const customer = await registerAndLogin();
    expect((await authed(customer.token).post(PATH).send({ limit: 10 })).status).toBe(403);
  });

  it('bounds the batch, so a cron cannot ask for the whole backlog at once', async () => {
    const token = await adminToken();
    expect((await authed(token).post(PATH).send({ limit: 100000 })).status).toBe(422);
    expect((await authed(token).post(PATH).send({ limit: 0 })).status).toBe(422);
    // No body at all is fine — the default applies.
    expect((await authed(token).post(PATH).send({})).status).toBe(200);
  });

  it('is safe to call repeatedly on an empty queue', async () => {
    const token = await adminToken();
    for (let i = 0; i < 3; i += 1) {
      // eslint-disable-next-line no-await-in-loop
      const res = await authed(token).post(PATH).send({ limit: 10 });
      expect(res.status).toBe(200);
    }
  });
});
