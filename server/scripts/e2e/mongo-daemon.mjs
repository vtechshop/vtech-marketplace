/**
 * An ephemeral MongoDB replica set, held open for as long as this process runs.
 *
 *   node scripts/e2e/mongo-daemon.mjs
 *   -> READY mongodb://127.0.0.1:PORT/?replicaSet=...
 *
 * WHY A DAEMON RATHER THAN A LIBRARY CALL
 * ---------------------------------------
 * The browser suite lives in `client/` and needs a database, but
 * `mongodb-memory-server` is a SERVER dependency and should stay one. Importing
 * it from the client would mean a second copy of a large binary-downloading
 * package in a second lockfile, and a client that knows how the backend stores
 * things. So the client spawns this, reads one line, and knows nothing else.
 *
 * A single-node REPLICA SET, not a standalone: `withTransaction` is used by
 * every atomic order and settlement path, and a standalone mongod rejects
 * transactions outright.
 *
 * Killed by the parent when the run finishes; the storage is in memory and
 * leaves nothing behind.
 */

import { MongoMemoryReplSet } from 'mongodb-memory-server';

const replicaSet = await MongoMemoryReplSet.create({
  replSet: { count: 1, storageEngine: 'wiredTiger' },
});

// The parent reads exactly this line. Keep the format stable.
process.stdout.write(`READY ${replicaSet.getUri()}\n`);

const shutdown = async () => {
  await replicaSet.stop().catch(() => {});
  process.exit(0);
};

process.on('SIGTERM', shutdown);
process.on('SIGINT', shutdown);

// Nothing else to do. Hold the event loop open until the parent kills us.
setInterval(() => {}, 1 << 30);
