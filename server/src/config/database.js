import mongoose from 'mongoose';
import env from './env.js';
import logger from './logger.js';

/**
 * Mongoose connection lifecycle.
 *
 * `connectDatabase` is awaited before the HTTP server starts listening, so the
 * process never accepts traffic it cannot serve. Render restarts the container
 * if this rejects, which is the behaviour we want.
 */

// Reject queries with fields that are not in the schema instead of silently
// dropping them. Catches typos in filters before they reach production.
mongoose.set('strictQuery', true);

let isConnected = false;

function registerConnectionEvents() {
  const { connection } = mongoose;

  connection.on('connected', () => {
    isConnected = true;
    logger.info('MongoDB connected', { host: connection.host, database: connection.name });
  });

  connection.on('error', (error) => {
    logger.error('MongoDB connection error', { message: error.message });
  });

  connection.on('disconnected', () => {
    isConnected = false;
    logger.warn('MongoDB disconnected');
  });

  connection.on('reconnected', () => {
    isConnected = true;
    logger.info('MongoDB reconnected');
  });
}

export async function connectDatabase() {
  if (isConnected) return mongoose.connection;

  registerConnectionEvents();

  await mongoose.connect(env.MONGODB_URI, {
    dbName: env.MONGODB_DB_NAME,
    // Fail fast rather than queueing requests behind a dead cluster.
    serverSelectionTimeoutMS: 10_000,
    socketTimeoutMS: 45_000,
    maxPoolSize: 10,
    minPoolSize: 1,
    autoIndex: !env.isProduction, // build indexes via migration in production
  });

  return mongoose.connection;
}

export async function disconnectDatabase() {
  if (!isConnected) return;
  await mongoose.connection.close(false);
  isConnected = false;
  logger.info('MongoDB connection closed');
}

/** Used by the health endpoint. */
export function getDatabaseStatus() {
  const states = ['disconnected', 'connected', 'connecting', 'disconnecting', 'uninitialized'];
  return {
    status: states[mongoose.connection.readyState] ?? 'unknown',
    readyState: mongoose.connection.readyState,
    database: mongoose.connection.name ?? null,
  };
}
