import env from './env.js';

/**
 * Deliberately dependency-free.
 *
 * In development it prints readable lines; in production it prints one JSON
 * object per line, which is what Render's log drain (and later Datadog /
 * Better Stack / CloudWatch) wants to ingest.
 *
 * Swapping in pino later means changing this file only.
 */

const LEVELS = { error: 0, warn: 1, info: 2, debug: 3 };
const threshold = LEVELS[env.LOG_LEVEL];

const COLORS = {
  error: '\x1b[31m',
  warn: '\x1b[33m',
  info: '\x1b[36m',
  debug: '\x1b[90m',
  reset: '\x1b[0m',
};

function write(level, message, context) {
  if (LEVELS[level] > threshold) return;

  const stream = level === 'error' ? process.stderr : process.stdout;

  if (env.isProduction) {
    stream.write(
      `${JSON.stringify({
        level,
        time: new Date().toISOString(),
        message,
        ...context,
      })}\n`,
    );
    return;
  }

  const time = new Date().toISOString().slice(11, 23);
  const tag = `${COLORS[level]}${level.toUpperCase().padEnd(5)}${COLORS.reset}`;
  const extra = context && Object.keys(context).length ? ` ${JSON.stringify(context)}` : '';

  stream.write(`${COLORS.debug}${time}${COLORS.reset} ${tag} ${message}${extra}\n`);
}

const logger = {
  error: (message, context) => write('error', message, context),
  warn: (message, context) => write('warn', message, context),
  info: (message, context) => write('info', message, context),
  debug: (message, context) => write('debug', message, context),
};

export default logger;
