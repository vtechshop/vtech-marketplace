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
import { execFileSync } from 'node:child_process';
import mongoose from 'mongoose';
import env from '../src/config/env.js';

const OK = '  ok   ';
const BAD = '  FAIL ';

/** The host a Mongo URI points at, with the credentials discarded. */
function mongoHost(uri) {
  try {
    const { hostname } = new URL(uri.replace(/^mongodb\+srv:/, 'mongodb:'));
    return hostname || '(unnamed host)';
  } catch {
    return '(unparseable MONGODB_URI)';
  }
}

/**
 * Ask the DRIVER whether the database is usable, rather than opening a socket.
 *
 * A raw TCP probe was the wrong question for the deployment this project
 * actually uses. A `mongodb+srv://` URI names a SEEDLIST, not a server: that
 * hostname answers a DNS SRV lookup and listens on nothing itself, so
 * connecting to it on 27017 fails however healthy the cluster is. This check
 * therefore reported "MongoDB is NOT reachable" for a working Atlas cluster and
 * sent the developer off to start a Docker container that is no part of this
 * setup — a preflight that fails only for the supported configuration.
 *
 * The driver resolves the seedlist, authenticates and selects a server. That is
 * the question that matters, and it is the same code path the API takes a second
 * later, so a pass here means the API will connect too.
 */
async function probeMongo(uri) {
  try {
    await mongoose.connect(uri, {
      dbName: env.MONGODB_DB_NAME,
      serverSelectionTimeoutMS: 8000,
    });

    // Registration, verification, checkout and settlement all write inside a
    // transaction, which MongoDB offers only on a replica set or a sharded
    // cluster. A standalone would fail those writes at runtime instead of here.
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    const replicated = Boolean(hello.setName || hello.msg === 'isdbgrid');

    await mongoose.disconnect();
    return { ok: true, replicated, topology: hello.setName ?? hello.msg ?? 'standalone' };
  } catch (error) {
    try {
      await mongoose.disconnect();
    } catch {
      /* there was nothing to close */
    }
    return { ok: false, message: error?.message ?? String(error) };
  }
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

const mongo = await probeMongo(env.MONGODB_URI);

if (mongo.ok) {
  console.log(`${OK} MongoDB reachable at ${mongoHost(env.MONGODB_URI)} (${mongo.topology})`);

  if (!mongo.replicated) {
    console.log(`${BAD} That server is a standalone, so transactions are unavailable`);
    problems.push(
      [
        '  Seller registration, verification submission, checkout and settlement',
        '  all write inside a transaction, which MongoDB offers only on a replica',
        '  set or a sharded cluster. Point MONGODB_URI at one; an Atlas cluster',
        '  already is one.',
      ].join('\n'),
    );
  }
} else {
  console.log(`${BAD} MongoDB is NOT reachable at ${mongoHost(env.MONGODB_URI)}`);
  problems.push(
    [
      `  The driver reported: ${mongo.message}`,
      '',
      '  The API cannot start without it, and the browser will show 502 /',
      '  "Could not load the storefront" rather than anything about a database.',
      '',
      '  Check, in this order:',
      '    1. MONGODB_URI in server/.env — username, password and cluster host.',
      '    2. Whether this machine\'s current IP is on the cluster\'s access list',
      '       (Atlas: Network Access). A changed IP is the usual cause of a',
      '       timeout here, and it is silent from the application\'s side.',
      '    3. That the cluster is running rather than paused.',
    ].join('\n'),
  );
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
