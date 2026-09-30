/**
 * Words for the procurement conversation, for both sides of it.
 *
 * The server decides where a request stands (`progress`: a stage, a label, a
 * message and who it is waiting on — see `server/src/services/rfqThread.service.js`).
 * This module only turns that into text, so the list, the detail page and the
 * navigation badges say the same thing in the same words.
 *
 * A plain module rather than a component file, so the components that use it
 * keep Fast Refresh.
 */

/** The list filters. Values match the server's `view` parameter. */
export const VIEW_OPTIONS = Object.freeze([
  { value: 'all', label: 'All' },
  { value: 'action', label: 'Action required' },
  { value: 'waiting', label: 'Waiting' },
  { value: 'negotiating', label: 'Negotiating' },
  { value: 'accepted', label: 'Accepted' },
  { value: 'rejected', label: 'Rejected' },
  { value: 'completed', label: 'Completed' },
]);

export const isView = (value) => VIEW_OPTIONS.some((option) => option.value === value);

/** "Your action required" / "Waiting for supplier" / "Completed". Always words, never only a colour. */
export function attentionLabel(progress) {
  if (!progress) return '';
  if (progress.attention === 'REQUIRED') return 'Your action required';
  if (progress.attention === 'WAITING') {
    return progress.waitingFor === 'BUYER' ? 'Waiting for buyer' : 'Waiting for supplier';
  }
  return 'Completed';
}

/** The other party, in words, for the person reading. */
export function counterpartyLabel(counterparty, audience) {
  if (audience === 'SELLER') return 'Business buyer';
  return counterparty?.name ? counterparty.name : 'Supplier';
}

/** Who did something, from the reader's side: "You", "Supplier", "Buyer", or the system. */
export function actorLabel(actor, audience) {
  if (actor === 'SYSTEM') return 'Marketplace';
  if (actor === 'BUYER') return audience === 'BUYER' ? 'You' : 'Buyer';
  return audience === 'SELLER' ? 'You' : 'Supplier';
}

/** A timeline event's headline. */
export function eventTitle(event, audience) {
  const mine =
    (event.actor === 'BUYER' && audience === 'BUYER') || (event.actor === 'SUPPLIER' && audience === 'SELLER');

  switch (event.kind) {
    case 'REQUESTED':
      return mine ? 'You requested a quotation' : 'Quotation requested';
    case 'QUESTION':
      return mine ? 'You asked a question' : event.actor === 'SUPPLIER' ? 'Supplier asked a question' : 'Buyer asked a question';
    case 'ANSWER':
      return mine ? 'You answered' : event.actor === 'BUYER' ? 'Buyer answered' : 'Supplier answered';
    case 'QUOTE':
      return event.draft ? 'Quotation drafted (not sent)' : mine ? 'You sent a quotation' : 'Quotation received';
    case 'COUNTER':
      return mine ? 'You sent a counter-offer' : event.actor === 'BUYER' ? 'Buyer sent a counter-offer' : 'Supplier sent a counter-offer';
    case 'FINAL':
      return mine ? 'You sent your final offer' : 'Supplier sent a final offer';
    case 'COUNTER_ACCEPTED':
      return mine ? 'You accepted the buyer’s counter-offer' : 'Supplier accepted your counter-offer';
    case 'ACCEPTED':
      return mine ? 'You accepted the quotation' : 'Buyer accepted the quotation';
    case 'REJECTED':
      return mine ? 'You rejected the quotation' : 'Buyer rejected the quotation';
    case 'QUOTE_WITHDRAWN':
      return mine ? 'You withdrew the quotation' : 'Supplier withdrew the quotation';
    case 'QUOTE_EXPIRED':
      return 'Quotation expired';
    case 'DECLINED':
      return mine ? 'You declined the request' : 'Supplier declined the request';
    case 'WITHDRAWN':
      return mine ? 'You withdrew the request' : 'Buyer withdrew the request';
    case 'EXPIRED':
      return 'Request expired';
    case 'ORDER_CREATED':
      return 'Order created';
    default:
      return 'Update';
  }
}

/** The kinds that carry a set of terms. */
export const TERMS_EVENTS = Object.freeze(['QUOTE', 'COUNTER', 'FINAL', 'COUNTER_ACCEPTED']);

/** What a request is about: "CutMaster Grinder" or "CutMaster Grinder + 2 more". */
export function requestTitle(lines = []) {
  if (lines.length === 0) return 'Request';
  return lines.length > 1 ? `${lines[0].name} + ${lines.length - 1} more` : lines[0].name;
}

/** "12 Oct 2026". */
export function shortDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/** "12 Oct 2026, 4:05 pm". */
export function dateTime(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return date.toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}

/** Total units across a set of lines. */
export const totalQuantity = (lines = []) => lines.reduce((sum, line) => sum + (line.quantity ?? 0), 0);

/** The unit name from a version line or an RFQ line, pluralised the way the listing is. */
export function unitWord(unit, count) {
  const word = unit || 'unit';
  return count === 1 || word.endsWith('s') ? word : `${word}s`;
}
