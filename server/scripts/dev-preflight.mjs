/**
 * Checks the two things `npm run dev` needs, before nodemon starts anything.
 *
 *   node scripts/dev-preflight.mjs
 *
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 * ---------------------------------------------------------------------------
 * Both of the ways local development breaks produce a misleading symptom, and
 * this project has now paid for each diagnosis more than once.
 *
 *   1. MongoDB is not running. The API refuses to boot without it — correctly,
 *      because a process that accepted traffic it could not serve would answer
 *      every request with a 500 and still look healthy to a load balancer. But
 *      what the developer SEES is `502 Bad Gateway` from the Vite proxy and
 *      "Could not load the storefront" in the browser, neither of which
 *      mentions a database.
 *
 *   2. A backend is already running. Node on Windows emits `listening` for a
 *      dual-stack bind and only then fails with EADDRINUSE, so `npm run dev`
 *      prints four confident "API listening on http://localhost:5000" lines
 *      and the process dies immediately afterwards. That reads as a server
 *      that started and then mysteriously crashed.
 *
 * Both are environment states, not code defects, and both are cheap to detect
 * before anything is started. This says which one it is and what to type next.
 *
 * ---------------------------------------------------------------------------
 * WHAT IT DELIBERATELY DOES NOT DO
 * ---------------------------------------------------------------------------
 *   - it never kills a process. A PID listening on 5000 might be the backend
 *     the developer is already using, or something else entirely; `taskkill /F`
 *     on whatever happens to be there is how you lose an unrelated service.
 *     This identifies the owner and stops.
 *   - it does not define a second source of configuration. `PORT` and
 *     `MONGODB_URI` are read from the API's own `config/env.js`, so preflight
 *     cannot drift from what the server will actually use.
 *   - it does not print the Mongo URI. A connection string for a managed
 *     cluster carries a username and password, and a boot log is one of the
 *     most widely-pasted artefacts a project produces. Host and port only.
 */

import net from 'node:net';
import dns from 'node:dns/promises';
import { execFileSync } from 'node:child_process';
import env from '../src/config/env.js';

const OK = '  ok   ';
const BAD = '  FAIL ';

/** Host and port from a Mongo URI, with the credentials discarded. */
function mongoAddress(uri) {
  try {
    const { hostname, port } = new URL(uri.replace(/^mongodb\+srv:/, 'mongodb:'));
    return {
      host: hostname || '127.0.0.1',
      port: Number(port) || 27017,
      srv: uri.startsWith('mongodb+srv:'),
    };
  } catch {
    return { host: '127.0.0.1', port: 27017, srv: false };
  }
}

/**
 * The real hosts behind a `mongodb+srv://` name.
 *
 * An SRV connection string does not name a server — it names a DNS record that
 * lists them. An Atlas SRV hostname has no A record at all (`ENODATA`), so
 * probing it directly answers "MongoDB is not reachable" for a cluster that is
 * perfectly healthy, and then advises `docker start mp-mongo` to somebody who
 * is deliberately not using Docker.
 *
 * So the lookup the driver does is the lookup this check does: resolve
 * `_mongodb._tcp.<host>` and probe what it points at.
 */
async function srvTargets(host) {
  const records = await dns.resolveSrv(`_mongodb._tcp.${host}`);
  return records.map((record) => ({ host: record.name, port: record.port }));
}

/**
 * Is anything accepting TCP connections there?
 *
 * Resolves on the socket's `close`, not on `connect`. Resolving earlier lets
 * the script reach its exit while the handle is still tearing down, and libuv
 * on Windows aborts the process with an assertion instead of returning an exit
 * code — which would turn this preflight into a worse failure than the one it
 * is reporting.
 */
function isListening(host, port, timeout = 1500) {
  return new Promise((resolve) => {
    const socket = net.createConnection({ host, port });
    let answer = false;

    socket.setTimeout(timeout);
    socket.once('connect', () => {
      answer = true;
      socket.destroy();
    });
    socket.once('timeout', () => socket.destroy());
    socket.once('error', () => socket.destroy());
    socket.once('close', () => resolve(answer));
  });
}

/**
 * Is the thing on this port OUR API?
 *
 * `/health` is unauthenticated and answers with the service name, so this
 * distinguishes "the backend you already started" from "some other program
 * that happens to own 5000" — a distinction that decides whether the right
 * next step is "use it" or "go and look at what that is".
 */
async function identifyPort(port) {
  try {
    // `localhost`, not `127.0.0.1`: the resolver tries both families, so a
    // listener bound only to `[::1]` is still identified rather than reported
    // as some unknown occupant.
    const response = await fetch(`http://localhost:${port}/health`, {
      signal: AbortSignal.timeout(2500),
    });
    const body = await response.json().catch(() => null);
    const looksLikeUs = response.ok && typeof body === 'object' && body !== null;
    return { reachable: true, marketplace: looksLikeUs, status: response.status };
  } catch {
    return { reachable: false, marketplace: false, status: null };
  }
}

/** The PID holding a port, for a report — never for a kill. */
function ownerOf(port) {
  try {
    if (process.platform === 'win32') {
      const out = execFileSync('netstat', ['-ano'], { encoding: 'utf8' });
      const line = out
        .split('\n')
        .find((l) => l.includes('LISTENING') && l.includes(`:${port} `));
      return line?.trim().split(/\s+/).pop() ?? null;
    }
    return execFileSync('lsof', ['-ti', `tcp:${port}`, '-sTCP:LISTEN'], {
      encoding: 'utf8',
    }).trim().split('\n')[0] || null;
  } catch {
    return null;
  }
}

const problems = [];

/* -------------------------------------------------------------- 1. MongoDB */

const mongo = mongoAddress(env.MONGODB_URI);

if (mongo.srv) {
  /**
   * A hosted cluster. Two things can be wrong and they have nothing to do with
   * each other: the SRV name may not resolve (wrong cluster, no DNS), or it may
   * resolve to hosts this machine cannot open a socket to (almost always an IP
   * that is not on the Atlas access list). They get different advice.
   */
  let targets = [];
  let lookupError = null;

  try {
    targets = await srvTargets(mongo.host);
  } catch (error) {
    lookupError = error.code ?? error.message;
  }

  if (lookupError) {
    console.log(`${BAD} MongoDB cluster ${mongo.host} did not resolve (${lookupError})`);
    problems.push(
      [
        '  MONGODB_URI names a mongodb+srv cluster whose DNS record could not be',
        '  found. Check the host in server/.env against the connection string in',
        '  Atlas (Connect -> Drivers), and check this machine has DNS.',
      ].join('\n'),
    );
  } else {
    const reachable = await Promise.all(
      targets.map((target) => isListening(target.host, target.port)),
    );
    const up = reachable.filter(Boolean).length;

    if (up > 0) {
      console.log(`${OK} MongoDB cluster ${mongo.host} reachable (${up}/${targets.length} nodes)`);
    } else {
      console.log(`${BAD} MongoDB cluster ${mongo.host} resolved, but no node accepted a connection`);
      problems.push(
        [
          `  ${targets.length} node(s) were found by DNS and none of them answered.`,
          '',
          '  This is almost always the Atlas access list: add this machine\'s current',
          '  IP under Network Access in Atlas. A VPN or a changed home IP has the',
          '  same effect. Credentials are NOT the issue here — this check never',
          '  authenticates, it only opens a socket.',
        ].join('\n'),
      );
    }
  }
} else {
  const mongoUp = await isListening(mongo.host, mongo.port);

  if (mongoUp) {
    console.log(`${OK} MongoDB reachable at ${mongo.host}:${mongo.port}`);
  } else {
    console.log(`${BAD} MongoDB is NOT reachable at ${mongo.host}:${mongo.port}`);
    problems.push(
      [
        '  The API cannot start without it, and the browser will show 502 /',
        '  "Could not load the storefront" rather than anything about a database.',
        '',
        '  Start the existing container (it keeps its data):',
        '      docker start mp-mongo',
        '',
        '  If Docker Desktop itself is not running, start that first. If the',
        '  container does not exist, docs/GETTING_STARTED.md has the create command —',
        '  transactions need a replica set, so it must be --replSet rs0.',
      ].join('\n'),
    );
  }
}

/* ------------------------------------------------------------ 2. API port */

/**
 * BOTH loopback families, because a listener on one is invisible from the
 * other. Vite, for instance, binds `[::1]` and nothing else unless told
 * otherwise — an IPv4-only probe reports its port as free, which is precisely
 * the wrong answer for a check whose whole job is to notice an occupied port.
 */
const portBusy = (
  await Promise.all([isListening('127.0.0.1', env.PORT), isListening('::1', env.PORT)])
).some(Boolean);

if (!portBusy) {
  console.log(`${OK} Port ${env.PORT} is free`);
} else {
  const who = await identifyPort(env.PORT);
  const pid = ownerOf(env.PORT);

  if (who.marketplace) {
    console.log(`${BAD} A marketplace API is ALREADY running on port ${env.PORT}${pid ? ` (PID ${pid})` : ''}`);
    problems.push(
      [
        '  Nothing is wrong — you already have a backend. Starting a second one',
        '  cannot bind the port, and Node prints "API listening" before it fails,',
        '  which makes the duplicate look like a crash.',
        '',
        '  Use the one that is running: http://localhost:5173 is already proxied',
        '  to it. To take it over instead, stop that process first, then re-run',
        `  npm run dev.${pid ? `  (It is PID ${pid} — check it before stopping it.)` : ''}`,
      ].join('\n'),
    );
  } else {
    console.log(`${BAD} Port ${env.PORT} is held by something that is NOT this API${pid ? ` (PID ${pid})` : ''}`);
    problems.push(
      [
        `  Whatever is on ${env.PORT} did not answer /health as the marketplace API`,
        `  (${who.reachable ? `it replied ${who.status}` : 'it accepted the connection but did not answer'}).`,
        '',
        '  Identify it before doing anything to it:',
        process.platform === 'win32'
          ? `      netstat -ano | findstr :${env.PORT}\n      tasklist /FI "PID eq ${pid ?? '<pid>'}"`
          : `      lsof -i :${env.PORT}`,
        '',
        '  Stop that program if it is safe to, or set PORT in server/.env to a free',
        '  port — but then VITE_DEV_API_PROXY in client/.env must match it, or the',
        '  Vite proxy will keep forwarding to a port with nothing behind it.',
      ].join('\n'),
    );
  }
}

/* ------------------------------------------------------------------ verdict */

/**
 * `process.exitCode` rather than `process.exit()`: the latter tears the loop
 * down while the probe sockets above are still closing, which on Windows ends
 * in a libuv assertion and an exit code nobody asked for. Setting the code and
 * letting Node drain naturally reports the real answer.
 */
if (problems.length === 0) {
  console.log('\nPreflight passed — starting the API.\n');
  process.exitCode = 0;
} else {
  console.error('\nCannot start the API yet:\n');
  for (const problem of problems) console.error(`${problem}\n`);
  process.exitCode = 1;
}
