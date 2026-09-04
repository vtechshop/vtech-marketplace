import ApiError from './ApiError.js';

/**
 * Explicit state transitions.
 *
 * Spec §67 enumerates the status vocabularies but not the legal edges between
 * them, which is how systems end up with an order that reached DELIVERED
 * without ever passing PAYMENT_VERIFIED. Every entity with a lifecycle declares
 * its transition table here and the service layer asks this before writing.
 *
 *   const orders = createStateMachine('RetailOrder', {
 *     PENDING:   ['PAYMENT_PENDING', 'CANCELLED'],
 *     CONFIRMED: ['PROCESSING', 'CANCELLED'],
 *     DELIVERED: [],                       // terminal
 *   });
 *
 *   orders.assertTransition(order.status, 'PROCESSING');
 */

export function createStateMachine(name, transitions) {
  const states = Object.keys(transitions);
  const stateSet = new Set(states);

  // Catch a typo in the table itself at module load rather than at runtime.
  for (const [from, targets] of Object.entries(transitions)) {
    if (!Array.isArray(targets)) {
      throw new TypeError(`${name}: transitions.${from} must be an array`);
    }
    for (const to of targets) {
      if (!stateSet.has(to)) {
        throw new TypeError(`${name}: transition ${from} -> ${to} names an unknown state`);
      }
    }
  }

  function can(from, to) {
    return Boolean(transitions[from]?.includes(to));
  }

  function assertTransition(from, to) {
    if (!stateSet.has(from)) {
      throw ApiError.internal(`${name}: unknown current state '${from}'`);
    }
    if (!stateSet.has(to)) {
      throw ApiError.badRequest(`${name}: unknown target state '${to}'`);
    }
    if (!can(from, to)) {
      throw ApiError.badRequest(
        `Cannot move ${name} from ${from} to ${to}`,
        {
          errors: [
            {
              field: 'status',
              message: `Allowed from ${from}: ${transitions[from].join(', ') || '(terminal)'}`,
            },
          ],
        },
      );
    }
    return true;
  }

  return {
    name,
    states,
    transitions,
    can,
    assertTransition,
    next: (from) => [...(transitions[from] ?? [])],
    isTerminal: (state) => (transitions[state]?.length ?? 0) === 0,
  };
}

export default createStateMachine;
