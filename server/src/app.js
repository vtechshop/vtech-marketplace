import crypto from 'node:crypto';
import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import compression from 'compression';
import cookieParser from 'cookie-parser';
import morgan from 'morgan';

import env from './config/env.js';
import logger from './config/logger.js';
import { getDatabaseStatus } from './config/database.js';
import { sanitizeRequest } from './middleware/sanitize.js';
import { globalLimiter } from './middleware/rateLimiter.js';
import { notFound } from './middleware/notFound.js';
import { errorHandler } from './middleware/errorHandler.js';
import v1Routes from './routes/v1/index.js';
import { registerAffiliateSubscribers } from './services/affiliate.subscribers.js';
import { registerSettlementSubscribers } from './services/settlement.subscribers.js';
import { registerNotificationSubscribers } from './services/notification.subscribers.js';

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
//    Phase N9: the inbound header is ACCEPTED but never TRUSTED VERBATIM.
//
//    An id supplied by the client is echoed into a response header, into every
//    structured log line, and into the JSON error envelope. Reflecting an
//    arbitrary string through all three is three separate problems: a header
//    containing CR/LF is either a response-splitting attempt or (on modern
//    Node) an ERR_INVALID_CHAR throw that turns a request into a 500; a
//    multi-kilobyte value is written to the log on every request; and control
//    characters corrupt the one-JSON-object-per-line format a log drain parses.
//
//    So the client's id is honoured only when it already looks like an id.
//    Anything else is replaced rather than rejected — the caller wanted
//    correlation, and refusing the request would be a strange way to provide it.
const REQUEST_ID_PATTERN = /^[A-Za-z0-9_.:-]{1,64}$/;

app.use((req, res, next) => {
  const supplied = req.get('x-request-id');
  req.id = supplied && REQUEST_ID_PATTERN.test(supplied) ? supplied : crypto.randomUUID();
  res.setHeader('X-Request-Id', req.id);
  next();
});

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
app.use(
  morgan(
    env.isProduction
      ? ':request-id :method :url :status :res[content-length] - :response-time ms'
      : ':method :url :status - :response-time ms',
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
