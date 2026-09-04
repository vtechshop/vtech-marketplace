import mongoose from 'mongoose';
import logger from '../config/logger.js';

/**
 * The single entry point for multi-document atomicity.
 *
 * Inventory reservation, order creation, settlement and payout all mutate
 * several collections in a way that must not half-apply. Spec §43 and §68.22–23
 * require it: a reservation that writes the hold but not the decrement is an
 * oversell.
 *
 * Requires a replica set. The production Atlas cluster is a 3-node set, and the
 * test harness boots mongodb-memory-server in replica-set mode for exactly this
 * reason — a standalone mongod silently cannot run this code path, which is why
 * local development must also use a single-node replica set (see
 * docs/GETTING_STARTED.md).
 *
 *   const order = await withTransaction(async (session) => {
 *     await Inventory.updateOne(filter, update, { session });
 *     return Order.create([doc], { session }).then(([created]) => created);
 *   });
 *
 * Every query inside the callback MUST be passed `{ session }`, or it runs
 * outside the transaction and will not roll back.
 */

/** Mongo marks retryable failures with these labels rather than fixed codes. */
const TRANSIENT_LABEL = 'TransientTransactionError';
const COMMIT_UNKNOWN_LABEL = 'UnknownTransactionCommitResult';

function hasLabel(error, label) {
  return typeof error?.hasErrorLabel === 'function'
    ? error.hasErrorLabel(label)
    : Boolean(error?.errorLabels?.includes(label));
}

export class TransactionUnsupportedError extends Error {
  constructor(cause) {
    super(
      'Transactions require a replica set. Point MONGODB_URI at Atlas, or run a local single-node replica set.',
    );
    this.name = 'TransactionUnsupportedError';
    this.cause = cause;
  }
}

/**
 * @param {(session: import('mongoose').ClientSession) => Promise<T>} work
 * @param {{ maxRetries?: number, label?: string }} [options]
 * @returns {Promise<T>}
 * @template T
 */
export async function withTransaction(work, { maxRetries = 3, label = 'transaction' } = {}) {
  if (typeof work !== 'function') {
    throw new TypeError('withTransaction requires a callback');
  }

  let attempt = 0;

  for (;;) {
    const session = await mongoose.startSession();
    try {
      let result;

      // withTransaction handles commit and abort, and retries the callback on
      // transient errors internally; the outer loop covers the cases it
      // surfaces rather than swallows.
      await session.withTransaction(async () => {
        result = await work(session);
      });

      return result;
    } catch (error) {
      const retryable = hasLabel(error, TRANSIENT_LABEL) || hasLabel(error, COMMIT_UNKNOWN_LABEL);

      if (retryable && attempt < maxRetries) {
        attempt += 1;
        const backoff = 25 * 2 ** (attempt - 1);
        logger.warn('Retrying transaction', { label, attempt, backoff });
        await new Promise((resolve) => setTimeout(resolve, backoff));
        continue;
      }

      // A standalone mongod rejects transactions outright. Say so clearly
      // rather than surfacing a raw driver message.
      if (
        error?.code === 20 ||
        /Transaction numbers are only allowed on a replica set/i.test(error?.message ?? '') ||
        /transactions are not supported/i.test(error?.message ?? '')
      ) {
        throw new TransactionUnsupportedError(error);
      }

      throw error;
    } finally {
      await session.endSession();
    }
  }
}

/** True when the connected deployment can run transactions. */
export async function supportsTransactions() {
  try {
    const hello = await mongoose.connection.db.admin().command({ hello: 1 });
    return Boolean(hello.setName || hello.msg === 'isdbgrid');
  } catch {
    return false;
  }
}

export default withTransaction;
