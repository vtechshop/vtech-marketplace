import app from './app.js';
import env from './config/env.js';
import logger from './config/logger.js';
import { connectDatabase, disconnectDatabase } from './config/database.js';
import { registerProcessErrorHandlers } from './middleware/errorHandler.js';

/**
 * Process entry point: connect the database, start listening, and shut down
 * cleanly when the platform asks.
 *
 * Render sends SIGTERM before replacing an instance. Draining in-flight
 * requests and closing the Mongo pool before exiting is what makes a deploy
 * invisible to users instead of a burst of failed requests.
 */

let server;

async function shutdown(signal, exitCode = 0) {
  logger.info(`Received ${signal}, shutting down gracefully`);

  // If a connection hangs, do not block the deploy forever.
  const forceExit = setTimeout(() => {
    logger.error('Graceful shutdown timed out, forcing exit');
    process.exit(1);
  }, 10_000);
  forceExit.unref();

  try {
    if (server) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
      logger.info('HTTP server closed');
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
    });

    server.on('error', (error) => {
      if (error.code === 'EADDRINUSE') {
        logger.error(`Port ${env.PORT} is already in use`);
      } else {
        logger.error('HTTP server error', { message: error.message });
      }
      process.exit(1);
    });
  } catch (error) {
    logger.error('Failed to start server', { message: error.message, stack: error.stack });
    process.exit(1);
  }
}

registerProcessErrorHandlers(shutdown);
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));

start();
