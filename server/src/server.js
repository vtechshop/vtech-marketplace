import app from './app.js';
import env from './config/env.js';
import logger from './config/logger.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { registerProcessErrorHandlers } from './middleware/errorHandler.js';
import { flushTelemetry } from './observability/index.js';
import { beginShutdown, isShuttingDown } from './middleware/shutdown.js';
import { startMaintenance, stopMaintenance, waitForMaintenanceIdle } from './maintenance/index.js';

/**
 * Process entry point: connect the database, start listening, and shut down
 * cleanly when the platform asks.
 *
 * Render sends SIGTERM before replacing an instance. Draining in-flight
 * requests and closing the Mongo pool before exiting is what makes a deploy
 * invisible to users instead of a burst of failed requests.
 */

let server;

/**
 * ---------------------------------------------------------------------------
 * SOCKET TIMEOUTS
 * ---------------------------------------------------------------------------
 * Node's defaults are 300s for a request and 5s for keep-alive. Both are wrong
 * behind a proxy, in opposite directions.
 *
 * `requestTimeout` — 300 seconds means a client that opens a connection and
 * dribbles bytes holds a socket, its buffers and an Express worker slot for
 * five minutes. That is a slow-loris with no attacker skill required, and it is
 * also what a request stuck on a hung outbound call looks like from the
 * outside. 30s is comfortably above every legitimate request this API serves;
 * the slowest is a multi-file upload, and the provider calls beneath a checkout
 * are capped at 10s each by `services/providerHttp.js`.
 *
 * `keepAliveTimeout` — must be LONGER than the proxy in front of it. Render's
 * proxy holds an idle upstream socket for 60s; if the app closes at 5s, the
 * proxy reuses a socket the app is closing and the client gets a sporadic 502
 * that reproduces for nobody. 65s clears it.
 *
 * `headersTimeout` must exceed `keepAliveTimeout`, or Node destroys keep-alive
 * connections while they are legitimately idle between requests.
 */
const REQUEST_TIMEOUT_MS = 30_000;
const KEEP_ALIVE_TIMEOUT_MS = 65_000;
const HEADERS_TIMEOUT_MS = 70_000;

/**
 * How long in-flight work may take to finish once SIGTERM arrives.
 *
 * Render allows 30 seconds before SIGKILL. 20 leaves room for the database and
 * telemetry to close afterwards, and it is above `REQUEST_TIMEOUT_MS` so a
 * request that started just before the signal can still complete normally.
 */
const DRAIN_TIMEOUT_MS = 20_000;
const FORCE_EXIT_MS = 25_000;

let shuttingDownAlready = false;

async function shutdown(signal, exitCode = 0) {
  /**
   * SIGTERM then SIGINT — or two SIGTERMs from an impatient orchestrator —
   * would otherwise run this twice, and the second run closes a server the
   * first is already draining.
   */
  if (shuttingDownAlready) return;
  shuttingDownAlready = true;

  logger.info(`Received ${signal}, shutting down gracefully`);

  // If something hangs, do not block the deploy forever.
  const forceExit = setTimeout(() => {
    logger.error('Graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, FORCE_EXIT_MS);
  forceExit.unref();

  /**
   * Stop scheduling sweeps before anything else. A tick that fired during the
   * drain would open a transaction against a database this function is about
   * to close, and it has nothing to do with the requests we are waiting for.
   */
  stopMaintenance();
  /**
   * A sweep already mid-batch is left to finish its current transaction, in
   * parallel with the HTTP drain and bounded by the same window, so it is
   * waited for below before the database closes — never longer than the drain.
   */
  const maintenanceIdle = waitForMaintenanceIdle(DRAIN_TIMEOUT_MS);

  try {
    if (server) {
      /**
       * DRAIN, then close.
       *
       * `server.close()` alone stops accepting NEW connections but resolves
       * only once every existing one is idle — which, with keep-alive, can mean
       * a browser holding an idle socket keeps the process alive to its force
       * limit. And on its own it says nothing about requests already running:
       * the callback can fire while a payment verification is mid-flight.
       *
       * So the order is: mark the instance draining (the health probe starts
       * failing, so the load balancer stops sending work), let in-flight
       * requests finish, then close.
       */
      const drained = await beginShutdown(DRAIN_TIMEOUT_MS);

      if (!drained.completed) {
        logger.warn('Shutting down with requests still in flight', {
          inFlight: drained.inFlight,
        });
      }

      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
        /**
         * Idle keep-alive sockets are closed explicitly. Without this the close
         * callback waits for a browser that may never send another byte.
         * Node 18.2+ provides it; the guard keeps this working if it is absent.
         */
        if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
      });

      logger.info('HTTP server closed', { drainedInMs: drained.durationMs });
    }

    /**
     * Phase 7. Flush telemetry BEFORE the database closes and before exit.
     *
     * Vendor SDKs batch events and send them on a timer. A process that exits
     * without flushing loses precisely the events describing why it exited —
     * `registerProcessErrorHandlers` calls this same shutdown after an uncaught
     * exception, so the last thing captured is the thing worth keeping. Bounded
     * internally, because a shutdown that hangs waiting for a tracker is worse
     * than one that loses a few events.
     */
    await flushTelemetry();

    const sweeps = await maintenanceIdle;
    if (!sweeps.idle) {
      // Every sweep is idempotent: whatever this one did not finish, the next
      // process picks up. Said once, so a cut-short run is never a mystery.
      logger.warn('Shutting down with a maintenance sweep still running', { pending: sweeps.pending });
    }

    await disconnectDatabase();
    clearTimeout(forceExit);
    process.exit(exitCode);
  } catch (error) {
    logger.error('Error during shutdown', { message: error.message });
    process.exit(1);
  }
}

async function start() {
  try {
    logger.info('Starting marketplace API', {
      environment: env.NODE_ENV,
      nodeVersion: process.version,
    });

    // Connect first: the process must not accept traffic it cannot serve.
    await connectDatabase();

    server = app.listen(env.PORT, () => {
      logger.info(`API listening on http://localhost:${env.PORT}`);
      logger.info(`Health check at http://localhost:${env.PORT}/health`);
      logger.info(`API base at http://localhost:${env.PORT}${env.API_PREFIX}/v1`);
      logger.info(`Readiness at http://localhost:${env.PORT}/health/ready`);

      /**
       * Background sweeps start only once the instance is actually serving.
       * Starting them earlier would have a maintenance transaction racing the
       * first request on a database connection that just opened.
       */
      startMaintenance();
    });

    server.requestTimeout = REQUEST_TIMEOUT_MS;
    server.keepAliveTimeout = KEEP_ALIVE_TIMEOUT_MS;
    server.headersTimeout = HEADERS_TIMEOUT_MS;

    server.on('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        logger.error(`Port ${env.PORT} is already in use`);
      } else {
        logger.error('HTTP server error', { message: error.message });
      }
      process.exit(1);
    });
  } catch (error) {
    /**
     * Boot failures are read by a developer staring at a browser, not by a log
     * aggregator.
     *
     * A database that is not running produces `MongooseServerSelectionError:
     * connect ECONNREFUSED 127.0.0.1:27017` and a stack trace pointing at
     * Mongoose internals. Meanwhile the browser shows `502 Bad Gateway` from
     * the Vite proxy, which says nothing at all — the proxy cannot know why its
     * target is absent. Connecting those two facts is a diagnosis, and it is
     * one this project has now paid for twice.
     *
     * So a connection failure says what it is and names the host. The HOST
     * ONLY, parsed out — never the URI, which for a managed cluster carries a
     * username and password, and a boot log is one of the most widely-pasted
     * artefacts a deployment produces.
     *
     * The behaviour is unchanged: the process still exits. A server that
     * accepted traffic it could not serve would answer every request with a
     * 500 and look healthy to a load balancer, which is worse than being down.
     */
    if (error?.name === 'MongooseServerSelectionError') {
      logger.error('Cannot reach MongoDB — the API cannot start without it', {
        host: mongoHostForDiagnostics(env.MONGODB_URI),
        hint: 'Is the database running? See docs/GETTING_STARTED.md.',
        message: error.message,
      });
    } else {
      logger.error('Failed to start server', { message: error.message, stack: error.stack });
    }

    process.exit(1);
  }
}

/**
 * The host and port from a Mongo URI, with everything else discarded.
 *
 * `mongodb+srv://user:hunter2@cluster0.abc.mongodb.net/db` becomes
 * `cluster0.abc.mongodb.net`. Returns a placeholder rather than throwing on an
 * unparseable value — a diagnostic helper must not become the reason a boot
 * failure is unreadable.
 */
function mongoHostForDiagnostics(uri) {
  try {
    return new URL(uri).host || 'unknown';
  } catch {
    return 'unparseable';
  }
}

registerProcessErrorHandlers(shutdown);
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

export { shutdown, isShuttingDown };

start();
