import { createStateMachine } from '../utils/stateMachine.js';
import { ORDER_STATUS } from '../constants/status.js';

/**
 * The order transition table, in a module of its own.
 *
 * WHY IT LIVES HERE AND NOT IN order.service.js
 * ---------------------------------------------
 * It started in `order.service.js`, which is correct on ownership grounds —
 * Person 1 owns the order because the buyer creates it. But Phase E gave a
 * second service a legitimate need to move an order: `payment.service.js` walks
 * PAYMENT_PENDING -> PAYMENT_VERIFIED -> CONFIRMED when a gateway confirms
 * money arrived.
 *
 * That left three options. Duplicating the table would let the two copies
 * disagree about what is legal, which is the worst possible outcome for a state
 * machine. Importing it back from `order.service.js` would create a cycle
 * (order -> payment -> order) whose behaviour depends on which module Node
 * happens to load first. Extracting it costs one file and removes both risks:
 * the table has no dependencies of its own, so nothing can cycle through it.
 *
 * `order.service.js` re-exports `orderStateMachine`, so every existing import
 * of it continues to work unchanged. This is a move, not a rewrite — the edges
 * below are exactly the ones declared in A4.
 *
 * Person 1 still owns the buyer-side edges and Person 2 the fulfilment ones.
 * Ownership is about who may add an edge and who implements the endpoints that
 * drive it; it was never about which file the constant sat in.
 */
export const ORDER_TRANSITIONS = Object.freeze({
  [ORDER_STATUS.PENDING]: [ORDER_STATUS.PAYMENT_PENDING, ORDER_STATUS.CANCELLED],
  /**
   * PAYMENT_PENDING -> CONFIRMED is CASH ON DELIVERY, and only that.
   *
   * A COD order is accepted before any money moves: the buyer pays the courier.
   * It never passes PAYMENT_VERIFIED, because nothing has been verified — the
   * payment stays due (`paymentStatus: PENDING`) until the cash is collected.
   * The one caller is `cashOnDelivery.service.confirm`, after eligibility is
   * checked and the stock committed. There is deliberately no endpoint that
   * sets an order's status directly (see admin.routes.js), so this edge is not
   * reachable any other way.
   */
  [ORDER_STATUS.PAYMENT_PENDING]: [
    ORDER_STATUS.PAYMENT_VERIFIED,
    ORDER_STATUS.CONFIRMED,
    ORDER_STATUS.CANCELLED,
  ],
  [ORDER_STATUS.PAYMENT_VERIFIED]: [ORDER_STATUS.CONFIRMED, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.CONFIRMED]: [ORDER_STATUS.PROCESSING, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.PROCESSING]: [ORDER_STATUS.PACKED, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.PACKED]: [ORDER_STATUS.READY_TO_SHIP],
  [ORDER_STATUS.READY_TO_SHIP]: [ORDER_STATUS.SHIPPED],
  [ORDER_STATUS.SHIPPED]: [ORDER_STATUS.IN_TRANSIT, ORDER_STATUS.DISPUTED],
  [ORDER_STATUS.IN_TRANSIT]: [ORDER_STATUS.DELIVERED, ORDER_STATUS.DISPUTED],
  [ORDER_STATUS.DELIVERED]: [
    ORDER_STATUS.BUYER_CONFIRMED,
    ORDER_STATUS.RETURNED,
    ORDER_STATUS.REFUND_REQUESTED,
    ORDER_STATUS.DISPUTED,
  ],
  [ORDER_STATUS.BUYER_CONFIRMED]: [ORDER_STATUS.COMPLETED],
  [ORDER_STATUS.COMPLETED]: [],
  [ORDER_STATUS.CANCELLED]: [],
  /**
   * Phase G. A refund request can end four ways: the money goes back with the
   * goods (RETURNED), the money goes back without them (REFUNDED — a quality
   * allowance), the request is declined and the order carries on (DELIVERED),
   * or it escalates (DISPUTED).
   */
  [ORDER_STATUS.REFUND_REQUESTED]: [
    ORDER_STATUS.REFUNDED,
    ORDER_STATUS.RETURNED,
    ORDER_STATUS.DELIVERED,
    ORDER_STATUS.DISPUTED,
  ],
  [ORDER_STATUS.RETURNED]: [ORDER_STATUS.REFUNDED],
  [ORDER_STATUS.REFUNDED]: [],
  /**
   * Phase G gave DISPUTED its inbound edges. It had none before, which meant
   * the state was declared but unreachable — a transition table that describes
   * a state nothing can enter is describing a state that does not exist.
   *
   * Disputes are raised only from SHIPPED onward: before goods move, the
   * buyer's remedy is cancellation, and offering both would let a buyer
   * escalate something they could simply undo. DELIVERED is the restore target
   * when an administrator rejects a dispute (Phase J).
   *
   * THE WAY BACK IS EVERY STATE A DISPUTE CAN BE RAISED FROM. A dispute that
   * closes without refunding the order in full puts it back where it stood —
   * and it can be raised from SHIPPED, IN_TRANSIT and REFUND_REQUESTED as well
   * as DELIVERED. Those three were inbound edges with no matching edge out, so
   * an order disputed before it arrived could never leave DISPUTED: its dispute
   * was withdrawn or decided, and the order stayed frozen for good.
   *
   * These are reachable only through `dispute.service`, which reads the target
   * from `statusBeforeDispute` — the state the order itself recorded on the way
   * in. Nothing a client sends chooses it. An order refunded IN FULL does not
   * come back this way at all: it ends at REFUNDED.
   */
  [ORDER_STATUS.DISPUTED]: [
    ORDER_STATUS.REFUNDED,
    ORDER_STATUS.COMPLETED,
    ORDER_STATUS.DELIVERED,
    ORDER_STATUS.RETURNED,
    ORDER_STATUS.SHIPPED,
    ORDER_STATUS.IN_TRANSIT,
    ORDER_STATUS.REFUND_REQUESTED,
  ],
});

export const orderStateMachine = createStateMachine('Order', ORDER_TRANSITIONS);

export default orderStateMachine;
