/**
 * Stock-hold situations for the browser suite, written straight to its database.
 *
 *   node scripts/e2e/stock-hold.mjs <mongoUri> '<command json>'
 *   -> DONE <result json>
 *
 *   { "action": "lapseAndSellOut", "orderId": "…", "sellOut"?: true }
 *     What happens to a payment whose stock hold ran out while it was in
 *     progress, and whose units somebody else then bought:
 *       1. the order's HELD reservation is released exactly as the reservation
 *          sweep releases one — units back to `available`, the reservation
 *          EXPIRED, the order's `stockReserved` / `reservationId` cleared;
 *       2. every unit then left on the shelf is sold elsewhere — `available` to
 *          zero and `onHand` down by the same, as a committed sale leaves them —
 *          so nothing remains for the payment to take again.
 *     With `"sellOut": false` only step 1 happens: the hold lapsed and the units
 *     are back on the shelf, still there to be taken again.
 *     Returns `{ lines: [{ inventory, bucket, quantity }] }` (what was sold) for `restock`.
 *   { "action": "expireAttempt", "paymentId": "…" }
 *     The attempt's time is up: its `expiresAt` moves into the past. Nothing
 *     else — the API's own payment sweep (on in this stack) then asks the
 *     gateway and closes it, exactly as it would after fifteen minutes.
 *     Returns `{ expired: true }`.
 *   { "action": "restock", "lines": [...] }
 *     Puts back exactly what `lapseAndSellOut` sold, so the shared seeded stock
 *     is as it was for the specs after this one.
 *
 * WHY NOT THROUGH THE API
 * -----------------------
 * Nothing in the API makes thirty minutes pass, and a second customer's sale
 * would leave a real order behind in the shared database. This puts the
 * counters where those two events leave them; the payment, the webhook, the
 * server's decision and the page are all the real thing.
 *
 * Models only: no service is imported, so the server's configuration (and any
 * `.env` beside it) is never loaded by this script.
 */

import mongoose from 'mongoose';
import Order from '../../src/models/Order.js';
import Payment from '../../src/models/Payment.js';
import Inventory from '../../src/models/Inventory.js';
import InventoryReservation, { RESERVATION_STATUS } from '../../src/models/InventoryReservation.js';

const [uri, raw] = process.argv.slice(2);
if (!uri || !raw) {
  process.stderr.write('usage: node scripts/e2e/stock-hold.mjs <mongoUri> <command json>\n');
  process.exit(2);
}
const command = JSON.parse(raw);

async function lapseAndSellOut(orderId, { sellOut = true } = {}) {
  const order = await Order.findById(orderId);
  if (!order?.reservationId) throw new Error(`order ${orderId} holds no reservation`);
  const reservation = await InventoryReservation.findById(order.reservationId);
  if (reservation?.status !== RESERVATION_STATUS.HELD) throw new Error(`order ${orderId}'s reservation is not HELD`);

  const sold = [];
  for (const line of reservation.lines) {
    if (!line.held) continue;
    const path = `buckets.${line.bucket}`;
    // 1. Released, as the sweep does…
    await Inventory.updateOne(
      { _id: line.inventory },
      { $inc: { [`${path}.available`]: line.quantity, [`${path}.reserved`]: -line.quantity } },
    );
    if (!sellOut) continue;
    // 2. …and then everything left on the shelf is sold to someone else.
    const shelf = await Inventory.findById(line.inventory).select('buckets').lean();
    const left = shelf.buckets[line.bucket]?.available ?? 0;
    if (left > 0) {
      await Inventory.updateOne(
        { _id: line.inventory },
        { $inc: { [`${path}.available`]: -left, [`${path}.onHand`]: -left } },
      );
      sold.push({ inventory: String(line.inventory), bucket: line.bucket, quantity: left });
    }
  }

  reservation.status = RESERVATION_STATUS.EXPIRED;
  reservation.releasedAt = new Date();
  reservation.releaseReason = 'Reservation expired';
  await reservation.save();
  await Order.updateOne(
    { _id: order._id, reservationId: reservation._id },
    { $set: { stockReserved: false, reservationId: null } },
  );

  return { lines: sold };
}

async function restock(lines = []) {
  for (const line of lines) {
    const path = `buckets.${line.bucket}`;
    await Inventory.updateOne(
      { _id: line.inventory },
      { $inc: { [`${path}.available`]: line.quantity, [`${path}.onHand`]: line.quantity } },
    );
  }
  return { restocked: lines.length };
}

await mongoose.connect(uri, { dbName: process.env.MONGODB_DB_NAME || 'e2e' });
try {
  let result;
  if (command.action === 'lapseAndSellOut') result = await lapseAndSellOut(command.orderId, { sellOut: command.sellOut !== false });
  else if (command.action === 'restock') result = await restock(command.lines);
  else if (command.action === 'expireAttempt') {
    const moved = await Payment.updateOne({ _id: command.paymentId }, { $set: { expiresAt: new Date(Date.now() - 1_000) } });
    if (moved.matchedCount !== 1) throw new Error(`no payment ${command.paymentId}`);
    result = { expired: true };
  }
  else throw new Error(`unknown action ${command.action}`);
  process.stdout.write(`DONE ${JSON.stringify(result)}\n`);
} finally {
  await mongoose.disconnect();
}
