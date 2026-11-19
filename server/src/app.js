import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';

import env from './config/env.js';
import logger from './config/logger.js';
import { getDatabaseStatus } from './config/database.js';
import { readiness } from './observability/health.js';
import { requestContext } from './middleware/requestContext.js';
import { trackRequests, refuseWhenDraining, isShuttingDown } from './middleware/shutdown.js';
import { sanitizeRequest } from './middleware/sanitize.js';
import { globalLimiter } from './middleware/rateLimiter.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import v1Routes from './routes/v1/index.js';
import { registerAffiliateSubscribers } from './services/affiliate.subscribers.js';
import { registerSettlementSubscribers } from './services/settlement.subscribers.js';
import { registerNotificationSubscribers } from './services/notification.subscribers.js';
import { safeRequestUrl } from './observability/safeUrl.js';

/**
 * Builds the Express application.
 *
 * Deliberately does NOT call `listen` — `server.js` owns the process
 * lifecycle. Keeping them separate means tests can import this app and drive
 * it in-process without binding a port.
 *
 * Middleware order below is load-bearing; each comment explains why.
 */
/**
 * Downstream effects subscribe to order events once, here, at module load.
 *
 * Registration is idempotent, and it lives beside the app rather than inside a
 * service so the wiring is visible in one place: reading this file tells you
 * what reacts to a paid order without grepping for emitters.
 */
registerAffiliateSubscribers();
/**
 * Phase K. Settlement reacts to DELIVERED, CANCELLED and REFUNDED — notably NOT
 * to PAID, because a paid order is not an earned one. See the header of
 * settlement.subscribers.js.
 */
registerSettlementSubscribers();
/**
 * Phase L. Notifications subscribe LAST, so an affiliate commission or a
 * settlement entry already exists by the time somebody is told about it —
 * handlers run in registration order, and a notification that arrives before
 * the thing it describes is a support ticket.
 */
registerNotificationSubscribers();

const app = express();

// Render terminates TLS at its proxy, so the real client IP arrives in
// X-Forwarded-For. Trusting exactly one hop lets rate limiting and req.ip work
// without letting a client spoof the header.
app.set('trust proxy', env.isProduction ? 1 : false);
app.disable('x-powered-by');

// 1. Correlation id, first, so every later log line and error response can
//    carry it. One id ties a user's bug report to its server-side trace.
//
//    Phase 7: this also opens the AsyncLocalStorage store that every log line
//    reads its correlation id from, which is why it must run before anything
//    that could log. The header handling — accepted but never trusted verbatim,
//    Phase N9 — moved into the middleware with it and is unchanged; see
//    middleware/requestContext.js for the full reasoning.
app.use(requestContext);

// 1b. Request draining, immediately after the correlation id so a refused
//     request still carries one, and before anything that could do work.
//
//     `trackRequests` counts a request from arrival to response end so
//     shutdown can wait for it; `refuseWhenDraining` answers 503 to anything
//     NEW once SIGTERM has arrived. See middleware/shutdown.js.
app.use(trackRequests);
app.use(refuseWhenDraining);

// 2. Security headers before anything can produce a response.
app.use(
  helmet({
    // This service returns JSON only; a CSP belongs on the Vercel frontend.
    contentSecurityPolicy: false,
    crossOriginResourcePolicy: { policy: 'cross-origin' },
  }),
);

// 3. CORS before the body is parsed, so preflights are answered cheaply.
const allowedOrigins = new Set(env.CORS_ORIGINS);

app.use(
  cors({
    origin(origin, callback) {
      // No Origin header: server-to-server, curl, or a health probe.
      if (!origin) return callback(null, true);
      if (allowedOrigins.has(origin)) return callback(null, true);

      logger.warn('Blocked by CORS', { origin });
      return callback(new Error(`Origin ${origin} is not allowed by CORS`));
    },
    // Required for the refresh-token cookie to cross Vercel -> Render.
    credentials: true,
    methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
    allowedHeaders: ['Content-Type', 'Authorization', 'X-Request-Id'],
    exposedHeaders: ['X-Request-Id'],
    maxAge: 86_400,
  }),
);

app.use(compression());

// 4. Body parsing with hard size caps. Without a limit, a single large request
//    can exhaust memory on a small Render instance.
//
//    The `verify` hook keeps the RAW bytes for payment webhooks only. Gateway
//    signatures are computed over exactly what was sent, and re-serialising
//    parsed JSON changes key order and number formatting, so a signature check
//    against the parsed object would either fail on valid requests or - far
//    worse - be "fixed" into verifying nothing. Scoped to the one path that
//    needs it, because retaining a copy of every request body would double the
//    memory cost of a large upload for no benefit.
const WEBHOOK_PATH = /\/payments\/webhook\//;

app.use(
  express.json({
    limit: '1mb',
    verify(req, _res, buffer) {
      if (WEBHOOK_PATH.test(req.originalUrl ?? req.url ?? '')) {
        req.rawBody = buffer.toString('utf8');
      }
    },
  }),
);
app.use(express.urlencoded({ extended: true, limit: '1mb' }));
app.use(cookieParser());

// 5. Strip Mongo operators from anything user-supplied, after parsing and
//    before any handler can reach the database with it.
app.use(sanitizeRequest);

// 6. Request logging.
morgan.token('request-id', (req) => req.id);
// The URL with secret and personal query values removed — `?token=` on an
// invoice link is a working credential (observability/safeUrl.js).
morgan.token('safe-url', (req) => safeRequestUrl(req));
app.use(
  morgan(
    env.isProduction
      ? ':request-id :method :safe-url :status :res[content-length] - :response-time ms'
      : ':method :safe-url :status - :response-time ms',
    {
      stream: { write: (message) => logger.info(message.trim()) },
      skip: (req) => req.path === '/health',
    },
  ),
);

// 7. Rate limiting after logging, so blocked requests are still recorded.
app.use(globalLimiter);

/**
 * Platform health check, deliberately outside the versioned API and outside
 * rate limiting concerns. Render polls this to decide whether the instance is
 * live, so it must stay cheap and dependency-free.
 */
app.get('/health', (_req, res) => {
  const database = getDatabaseStatus();
  const healthy = database.readyState === 1;

  res.status(healthy ? 200 : 503).json({
    success: healthy,
    message: healthy ? 'Service healthy' : 'Database unavailable',
    data: {
      uptime: Math.floor(process.uptime()),
      environment: env.NODE_ENV,
      database,
      timestamp: new Date().toISOString(),
    },
  });
});

/**
 * Readiness, as opposed to the liveness probe above.
 *
 * Separate endpoint rather than fields added to `/health`, for three reasons
 * that all point the same way:
 *
 *   - `/health` is polled by Render every few seconds to decide whether to keep
 *     this instance in rotation. It must stay free. This one runs a `ping` and
 *     a grouped aggregation.
 *   - the E2E suite and the platform both assert `/health`'s current shape.
 *     Changing it to carry a queue report would be a contract change made for
 *     an operator's convenience.
 *   - they answer different questions. "Is this process alive" keeps traffic
 *     flowing; "can this deployment do its job" is read by a person during an
 *     incident, and the honest answer to it is several paragraphs long.
 *
 * 503 ONLY when the database cannot be queried — see observability/health.js
 * for why a degraded rail must not take a working storefront out of rotation.
 *
 * Reports states, never values: no keys, no URIs, no DSNs.
 */
app.get('/health/ready', async (_req, res) => {
  const report = await readiness();

  /**
   * Draining is a readiness failure, and this is what makes a deploy quiet.
   *
   * The moment SIGTERM arrives the probe answers 503, the load balancer stops
   * routing here, and the instance finishes the requests it already has. Report
   * it as a component so the reason is visible rather than inferred from a bare
   * 503 during a deploy window.
   */
  if (isShuttingDown()) {
    report.ready = false;
    report.components.process = { state: 'draining' };
    report.degraded.push('process');
  }

  res.status(report.ready ? 200 : 503).json({
    success: report.ready,
    message: report.ready
      ? report.degraded.length
        ? `Ready, with ${report.degraded.length} degraded component(s)`
        : 'Ready'
      : 'Not ready',
    data: report,
  });
});

app.get('/', (_req, res) => {
  res.json({
    success: true,
    message: 'Marketplace API',
    data: {
      version: 'v1',
      documentation: `${env.API_PREFIX}/v1/health`,
    },
  });
});

// 8. The versioned API.
app.use(`${env.API_PREFIX}/v1`, v1Routes);

// 9. Terminal handlers, always last and always in this order.
app.use(notFound);
app.use(errorHandler);

export default app;
