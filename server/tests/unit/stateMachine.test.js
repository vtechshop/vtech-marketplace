import { describe, it, expect } from 'vitest';
import { createStateMachine } from '../../src/utils/stateMachine.js';
import { ORDER_STATUS } from '../../src/constants/status.js';

const orders = createStateMachine('Order', {
  [ORDER_STATUS.PENDING]: [ORDER_STATUS.PAYMENT_PENDING, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.PAYMENT_PENDING]: [ORDER_STATUS.PAYMENT_VERIFIED, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.PAYMENT_VERIFIED]: [ORDER_STATUS.CONFIRMED, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.CONFIRMED]: [ORDER_STATUS.PROCESSING, ORDER_STATUS.CANCELLED],
  [ORDER_STATUS.PROCESSING]: [ORDER_STATUS.PACKED],
  [ORDER_STATUS.PACKED]: [ORDER_STATUS.READY_TO_SHIP],
  [ORDER_STATUS.READY_TO_SHIP]: [ORDER_STATUS.SHIPPED],
  [ORDER_STATUS.SHIPPED]: [ORDER_STATUS.IN_TRANSIT],
  [ORDER_STATUS.IN_TRANSIT]: [ORDER_STATUS.DELIVERED],
  [ORDER_STATUS.DELIVERED]: [ORDER_STATUS.BUYER_CONFIRMED, ORDER_STATUS.RETURNED],
  [ORDER_STATUS.BUYER_CONFIRMED]: [ORDER_STATUS.COMPLETED],
  [ORDER_STATUS.COMPLETED]: [],
  [ORDER_STATUS.CANCELLED]: [],
  [ORDER_STATUS.RETURNED]: [ORDER_STATUS.REFUNDED],
  [ORDER_STATUS.REFUNDED]: [],
  [ORDER_STATUS.DISPUTED]: [ORDER_STATUS.REFUNDED, ORDER_STATUS.COMPLETED],
});

describe('state machine', () => {
  it('allows a declared transition', () => {
    expect(orders.can(ORDER_STATUS.PENDING, ORDER_STATUS.PAYMENT_PENDING)).toBe(true);
    expect(orders.assertTransition(ORDER_STATUS.CONFIRMED, ORDER_STATUS.PROCESSING)).toBe(true);
  });

  it('blocks the skip this exists to prevent (§67)', () => {
    // Delivering an order that was never paid for.
    expect(orders.can(ORDER_STATUS.PENDING, ORDER_STATUS.DELIVERED)).toBe(false);
    expect(() => orders.assertTransition(ORDER_STATUS.PENDING, ORDER_STATUS.DELIVERED)).toThrow(
      /Cannot move Order from PENDING to DELIVERED/,
    );
  });

  it('blocks moving backwards', () => {
    expect(orders.can(ORDER_STATUS.SHIPPED, ORDER_STATUS.PROCESSING)).toBe(false);
  });

  it('treats terminal states as terminal', () => {
    expect(orders.isTerminal(ORDER_STATUS.COMPLETED)).toBe(true);
    expect(orders.isTerminal(ORDER_STATUS.CANCELLED)).toBe(true);
    expect(orders.isTerminal(ORDER_STATUS.PROCESSING)).toBe(false);
    expect(() => orders.assertTransition(ORDER_STATUS.COMPLETED, ORDER_STATUS.PROCESSING)).toThrow();
  });

  it('surfaces a 400, not a 500, for an illegal transition', () => {
    try {
      orders.assertTransition(ORDER_STATUS.PENDING, ORDER_STATUS.DELIVERED);
      throw new Error('should have thrown');
    } catch (error) {
      expect(error.statusCode).toBe(400);
      expect(error.errors[0].message).toContain('Allowed from PENDING');
    }
  });

  it('reports an unknown current state as a server error, not user error', () => {
    try {
      orders.assertTransition('NONSENSE', ORDER_STATUS.PROCESSING);
      throw new Error('should have thrown');
    } catch (error) {
      expect(error.statusCode).toBe(500);
    }
  });

  it('lists the legal next states', () => {
    expect(orders.next(ORDER_STATUS.DELIVERED)).toEqual([
      ORDER_STATUS.BUYER_CONFIRMED,
      ORDER_STATUS.RETURNED,
    ]);
    expect(orders.next(ORDER_STATUS.COMPLETED)).toEqual([]);
  });

  it('rejects a transition table naming an undeclared state', () => {
    expect(() => createStateMachine('Broken', { A: ['B'] })).toThrow(/unknown state/);
  });
});
