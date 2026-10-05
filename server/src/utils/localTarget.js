/**
 * ==========================================================================
 *  IS THIS ADDRESS ON THIS MACHINE?
 * ==========================================================================
 *
 * For scripts that must never run against anything shared: the demo seed
 * creates accounts with a password that is written in the repository, and
 * resets the administrator's to it. Pointed at a real database, that is an
 * administrator anyone can sign in as.
 *
 * `NODE_ENV` cannot answer the question. A developer's environment is
 * "development" whatever it is connected to, and a development `.env` can
 * carry the address of a hosted cluster.
 *
 * THE RULE IS LOOPBACK, AND THE DEFAULT IS NO
 * -------------------------------------------
 * An address is local only if it can be PROVED local: every host it names is
 * `localhost`, an address in 127.0.0.0/8, or `::1`. Everything else is refused —
 * a hostname that merely contains "localhost", a private-network address (a
 * staging box is on one), `0.0.0.0`, `host.docker.internal`, and anything that
 * cannot be parsed. A DNS-seedlist address (`mongodb+srv://`) is refused
 * outright: its real hosts are in a DNS record this code never sees.
 *
 * Parsed, never substring-matched. `mongodb://user:localhost@db.example.com`
 * contains "localhost" and is somebody else's server.
 *
 * NOTHING IS ECHOED. A refusal names the script and the rule. It never repeats
 * the address, which is where the password is.
 *
 * This is deliberately stricter than, and separate from, the check in
 * `config/productionSafety.js`, which asks the opposite question for a
 * different reason ("is production pointed at a developer's machine?") and is
 * right to be generous about what counts as local.
 */

const IPV4_LOOPBACK = /^127\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)\.(25[0-5]|2[0-4]\d|1?\d?\d)$/;

/** A bare host — no port, no brackets — that is this machine and nothing else. */
function isLoopbackHost(host) {
  if (typeof host !== 'string') return false;
  const name = host.trim().toLowerCase();
  if (name === 'localhost') return true;
  if (name === '::1') return true;
  return IPV4_LOOPBACK.test(name);
}

/**
 * Split one `host[:port]` entry of a MongoDB host list into its host.
 * Returns null for anything that is not exactly a host with an optional
 * numeric port — the caller treats null as "not local".
 */
function hostOf(entry) {
  const value = entry.trim();
  if (value === '') return null;

  // IPv6 must be bracketed in a connection string: [::1] or [::1]:27017.
  if (value.startsWith('[')) {
    const match = /^\[([0-9a-f:.]+)\](?::(\d{1,5}))?$/i.exec(value);
    return match ? match[1] : null;
  }

  const match = /^([a-z0-9.-]+)(?::(\d{1,5}))?$/i.exec(value);
  return match ? match[1] : null;
}

/**
 * Whether a MongoDB connection string names ONLY this machine.
 *
 * True for `mongodb://localhost…`, `mongodb://127.0.0.1…`, `mongodb://[::1]…`,
 * with or without credentials, a port, a database or options — and for a list
 * of hosts only when every one of them is loopback. False for everything else.
 */
export function isLocalMongoUri(uri) {
  if (typeof uri !== 'string') return false;

  // The scheme, exactly. `mongodb+srv` resolves its hosts from DNS.
  const scheme = /^mongodb:\/\//i.exec(uri.trim());
  if (!scheme) return false;

  const rest = uri.trim().slice(scheme[0].length);

  // The authority ends at the first `/` or `?`. A raw `/` cannot appear in
  // credentials (it must be percent-encoded), so this cut is safe.
  const authority = rest.split(/[/?]/)[0];
  if (authority === '') return false;

  // Credentials end at the LAST `@`: a password may contain one unencoded,
  // and whatever follows the last one is what the driver connects to.
  const hostList = authority.slice(authority.lastIndexOf('@') + 1);
  if (hostList === '') return false;

  const hosts = hostList.split(',').map(hostOf);
  return hosts.length > 0 && hosts.every((host) => host !== null && isLoopbackHost(host));
}

/**
 * Whether an HTTP(S) address names this machine: the API a script drives.
 * Credentials in the address are not accepted at all.
 */
export function isLocalHttpUrl(address) {
  if (typeof address !== 'string') return false;

  let url;
  try {
    url = new URL(address.trim());
  } catch {
    return false;
  }

  if (url.protocol !== 'http:' && url.protocol !== 'https:') return false;
  if (url.username !== '' || url.password !== '') return false;

  // `URL` keeps the brackets on an IPv6 host.
  const host = url.hostname.startsWith('[') ? url.hostname.slice(1, -1) : url.hostname;
  return isLoopbackHost(host);
}

/** Raised by the assertions below. Carries no address and no credential. */
export class NotLocalTargetError extends Error {
  constructor(message) {
    super(message);
    this.name = 'NotLocalTargetError';
  }
}

/**
 * Refuse unless the database is on this machine.
 * `script` is the name to put in the message, e.g. "seed:demo".
 */
export function assertLocalMongoUri(uri, script = 'This script') {
  if (isLocalMongoUri(uri)) return;

  throw new NotLocalTargetError(
    `${script} is restricted to a local MongoDB database (localhost, 127.0.0.1 or [::1]) ` +
      'and the configured MONGODB_URI is not one. Nothing was connected to and nothing was written.',
  );
}

/** Refuse unless the API being driven is on this machine. */
export function assertLocalHttpUrl(address, script = 'This script', variable = 'the API address') {
  if (isLocalHttpUrl(address)) return;

  throw new NotLocalTargetError(
    `${script} is restricted to an API running on this machine (localhost, 127.0.0.1 or [::1]) ` +
      `and ${variable} is not one. Nothing was requested and nothing was written.`,
  );
}
