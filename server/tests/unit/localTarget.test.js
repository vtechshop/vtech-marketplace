import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import {
  isLocalMongoUri,
  isLocalHttpUrl,
  assertLocalMongoUri,
  assertLocalHttpUrl,
  NotLocalTargetError,
} from '../../src/utils/localTarget.js';
import { assertSeedTargetsAreLocal } from '../../scripts/seed-demo.js';

/**
 * ==========================================================================
 *  THE DEMO SEED RUNS ONLY AGAINST THIS MACHINE
 * ==========================================================================
 *
 * `npm run seed:demo` creates accounts with a password that is written in the
 * repository and resets the administrator's to it. Its only guard was
 * `NODE_ENV !== 'production'` — and a development environment can be connected
 * to a hosted database. Pointed at one, the seed made an administrator anyone
 * could sign in as.
 *
 * The rule now: every host in the database address, and the API address the
 * seed drives, must be PROVABLY loopback. Anything else — including anything
 * that cannot be parsed — is refused.
 *
 * Pure functions. Nothing here connects to, or could connect to, a database.
 * Every address below is made up.
 */

const LOCAL = [
  ['localhost, default port', 'mongodb://localhost'],
  ['localhost with port and database', 'mongodb://localhost:27017/marketplace'],
  ['127.0.0.1', 'mongodb://127.0.0.1:27017/marketplace'],
  ['127.0.0.1 with options', 'mongodb://127.0.0.1:27017/?replicaSet=rs0&retryWrites=true'],
  ['another address in 127/8', 'mongodb://127.0.1.5:27017/marketplace'],
  ['IPv6 loopback', 'mongodb://[::1]:27017/marketplace'],
  ['IPv6 loopback, no port', 'mongodb://[::1]/marketplace'],
  ['upper-case host and scheme', 'MONGODB://LOCALHOST:27017/marketplace'],
  ['credentials', 'mongodb://seed:s3cret@localhost:27017/marketplace?authSource=admin'],
  ['an @ inside the password', 'mongodb://seed:p@ss@127.0.0.1:27017/marketplace'],
  ['a host-like password', 'mongodb://seed:db.example.com@localhost:27017/marketplace'],
  ['several hosts, all loopback', 'mongodb://localhost:27017,127.0.0.1:27018,[::1]:27019/marketplace?replicaSet=rs0'],
];

const NOT_LOCAL = [
  ['a DNS-seedlist (Atlas) address', 'mongodb+srv://seed:s3cret@cluster0.abcde.mongodb.net/marketplace'],
  ['a DNS-seedlist address naming localhost', 'mongodb+srv://localhost/marketplace'],
  ['an arbitrary hostname', 'mongodb://db.example.com:27017/marketplace'],
  ['a hostname that starts with localhost', 'mongodb://localhost.example.com:27017/marketplace'],
  ['a hostname that ends with localhost', 'mongodb://evil-localhost:27017/marketplace'],
  ['"localhost" as a username', 'mongodb://localhost:pw@db.example.com:27017/marketplace'],
  ['"localhost" as a password', 'mongodb://seed:localhost@db.example.com:27017/marketplace'],
  ['"127.0.0.1" as a password', 'mongodb://seed:127.0.0.1@db.example.com/marketplace'],
  ['"localhost" as the database name', 'mongodb://db.example.com:27017/localhost'],
  ['"localhost" in the options', 'mongodb://db.example.com:27017/marketplace?appName=localhost'],
  ['a public IP', 'mongodb://203.0.113.10:27017/marketplace'],
  ['a private 10/8 address', 'mongodb://10.0.0.5:27017/marketplace'],
  ['a private 192.168/16 address', 'mongodb://192.168.1.20:27017/marketplace'],
  ['a private 172.16/12 address', 'mongodb://172.16.4.2:27017/marketplace'],
  ['the unspecified address', 'mongodb://0.0.0.0:27017/marketplace'],
  ['the docker host alias', 'mongodb://host.docker.internal:27017/marketplace'],
  ['an address that only looks like 127/8', 'mongodb://127.0.0.1.example.com:27017/marketplace'],
  ['an out-of-range 127 address', 'mongodb://127.0.0.999:27017/marketplace'],
  ['a non-loopback IPv6 address', 'mongodb://[2001:db8::1]:27017/marketplace'],
  ['an unbracketed IPv6 loopback', 'mongodb://::1:27017/marketplace'],
  ['one remote host among local ones', 'mongodb://localhost:27017,db.example.com:27017/marketplace'],
  ['a remote host listed first', 'mongodb://db.example.com:27017,localhost:27017/marketplace'],
  ['no host at all', 'mongodb://'],
  ['credentials and no host', 'mongodb://seed:s3cret@/marketplace'],
  ['an empty host in the list', 'mongodb://localhost:27017,/marketplace'],
  ['a non-numeric port', 'mongodb://localhost:abc/marketplace'],
  ['another scheme', 'http://localhost:27017/marketplace'],
  ['no scheme', 'localhost:27017/marketplace'],
  ['an empty string', ''],
  ['whitespace', '   '],
  ['not a URI', 'not a connection string'],
];

describe('a MongoDB address is local only when every host is loopback', () => {
  for (const [label, uri] of LOCAL) {
    it(`accepts ${label}`, () => {
      expect(isLocalMongoUri(uri)).toBe(true);
      expect(() => assertLocalMongoUri(uri, 'seed:demo')).not.toThrow();
    });
  }

  for (const [label, uri] of NOT_LOCAL) {
    it(`refuses ${label}`, () => {
      expect(isLocalMongoUri(uri)).toBe(false);
      expect(() => assertLocalMongoUri(uri, 'seed:demo')).toThrow(NotLocalTargetError);
    });
  }

  it('refuses anything that is not a string', () => {
    for (const value of [undefined, null, 27017, {}, [], ['mongodb://localhost'], true]) {
      expect(isLocalMongoUri(value)).toBe(false);
      expect(() => assertLocalMongoUri(value, 'seed:demo')).toThrow(NotLocalTargetError);
    }
  });
});

describe('the API address the seed drives must be loopback too', () => {
  for (const address of [
    'http://127.0.0.1:5000',
    'http://localhost:5000',
    'http://[::1]:5000',
    'https://localhost',
    'http://127.0.0.1:5000/',
  ]) {
    it(`accepts ${address}`, () => {
      expect(isLocalHttpUrl(address)).toBe(true);
    });
  }

  for (const address of [
    'https://api.example.com',
    'http://localhost.example.com:5000',
    'http://10.0.0.5:5000',
    'http://203.0.113.10',
    'http://0.0.0.0:5000',
    'http://seed:s3cret@localhost:5000',
    'ftp://localhost',
    'localhost:5000',
    '',
    undefined,
  ]) {
    it(`refuses ${JSON.stringify(address)}`, () => {
      expect(isLocalHttpUrl(address)).toBe(false);
      expect(() => assertLocalHttpUrl(address, 'seed:demo', 'AUDIT_API_BASE')).toThrow(NotLocalTargetError);
    });
  }
});

describe('a refusal says why, and gives nothing away', () => {
  const SECRET_URI = 'mongodb+srv://seedUser:Sup3r-S3cret-Pw@cluster0.abcde.mongodb.net/marketplace?retryWrites=true';

  function refusal(run) {
    try {
      run();
    } catch (error) {
      return error;
    }
    throw new Error('expected a refusal');
  }

  it('names the script and the rule', () => {
    const error = refusal(() => assertLocalMongoUri(SECRET_URI, 'seed:demo'));

    expect(error).toBeInstanceOf(NotLocalTargetError);
    expect(error.message).toContain('seed:demo');
    expect(error.message).toMatch(/restricted to a local MongoDB database/);
    expect(error.message).toMatch(/Nothing was connected to/);
  });

  it('never repeats the address, the host, the user or the password', () => {
    const error = refusal(() => assertLocalMongoUri(SECRET_URI, 'seed:demo'));
    const everything = `${error.message}\n${error.stack}\n${JSON.stringify(error)}`;

    for (const part of ['Sup3r-S3cret-Pw', 'seedUser', 'cluster0', 'mongodb.net', 'mongodb+srv', 'retryWrites']) {
      expect(everything, `the refusal leaked "${part}"`).not.toContain(part);
    }
  });

  it('gives the same message whatever was wrong with the address', () => {
    const messages = new Set(
      NOT_LOCAL.map(([, uri]) => refusal(() => assertLocalMongoUri(uri, 'seed:demo')).message),
    );
    expect(messages.size).toBe(1);
  });

  it('does not repeat a remote API address either', () => {
    const error = refusal(() => assertLocalHttpUrl('https://seed:s3cret@api.example.com', 'seed:demo', 'AUDIT_API_BASE'));
    const everything = `${error.message}\n${error.stack}`;

    expect(error.message).toContain('AUDIT_API_BASE');
    for (const part of ['api.example.com', 's3cret']) expect(everything).not.toContain(part);
  });
});

describe('the demo seed checks both of its targets before touching either', () => {
  const LOCAL_DB = 'mongodb://127.0.0.1:27017/marketplace';
  const LOCAL_API = 'http://127.0.0.1:5000';

  it('passes when the database and the API are both on this machine', () => {
    expect(() => assertSeedTargetsAreLocal({ mongoUri: LOCAL_DB, apiBase: LOCAL_API })).not.toThrow();
  });

  it('refuses a hosted database, even with a local API', () => {
    expect(() =>
      assertSeedTargetsAreLocal({
        mongoUri: 'mongodb+srv://seed:s3cret@cluster0.abcde.mongodb.net/marketplace',
        apiBase: LOCAL_API,
      }),
    ).toThrow(NotLocalTargetError);
  });

  it('refuses a remote API, even with a local database', () => {
    expect(() => assertSeedTargetsAreLocal({ mongoUri: LOCAL_DB, apiBase: 'https://api.example.com' })).toThrow(
      NotLocalTargetError,
    );
  });

  it('refuses when either is missing', () => {
    expect(() => assertSeedTargetsAreLocal({ apiBase: LOCAL_API })).toThrow(NotLocalTargetError);
    expect(() => assertSeedTargetsAreLocal({ mongoUri: LOCAL_DB })).toThrow(NotLocalTargetError);
    expect(() => assertSeedTargetsAreLocal()).toThrow(NotLocalTargetError);
  });

  /**
   * The order is the protection: the check has to come before the first
   * request and before the connection. Read from the source, because running
   * `main()` here would mean contacting a database.
   */
  it('runs the check before the API is called and before the database is connected', () => {
    const source = readFileSync(fileURLToPath(new URL('../../scripts/seed-demo.js', import.meta.url)), 'utf8');
    const main = source.slice(source.indexOf('async function main()'));

    const check = main.indexOf('assertSeedTargetsAreLocal(');
    const firstRequest = main.indexOf('apiIsUp()');
    const connect = main.indexOf('connectDatabase()');

    expect(check).toBeGreaterThan(-1);
    expect(firstRequest).toBeGreaterThan(check);
    expect(connect).toBeGreaterThan(check);
  });

  it('keeps the production guard it already had', () => {
    const source = readFileSync(fileURLToPath(new URL('../../scripts/seed-demo.js', import.meta.url)), 'utf8');
    expect(source).toMatch(/process\.env\.NODE_ENV === 'production'/);
    expect(source).toMatch(/seed:demo refuses to run with NODE_ENV=production/);
  });
});
