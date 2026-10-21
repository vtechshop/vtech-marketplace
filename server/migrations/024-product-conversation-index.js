/**
 * ==========================================================================
 *  024 — one buyer ↔ supplier thread per wholesale listing
 * ==========================================================================
 *
 * The B2B product page now offers "Message Supplier", which opens a thread
 * whose context is a PRODUCT rather than an RFQ. `openForProduct` is idempotent
 * the same way `openForRfq` is: it relies on a unique index to settle a race,
 * returning the winner's thread when its own insert loses on duplicate key.
 *
 * WHY THIS MIGRATION EXISTS
 * -------------------------
 * `database.js` sets `autoIndex: !env.isProduction`, so production builds
 * indexes here and nowhere else. Without this file the new index would exist on
 * every developer machine and in every test run — where the specs would pass —
 * and be absent in production, which is the one place a double click actually
 * happens. The guarantee would be missing exactly where it is needed, and
 * nothing would report it.
 *
 * THE INDEX
 * ---------
 * `one_conversation_per_buyer_seller_product`, unique over
 * `{ buyer, seller, product }`, partial on `product` being an ObjectId.
 *
 * Keyed on all three rather than on `product` alone, because a listing is
 * discussed by many buyers and a unique key on the product by itself would let
 * the first buyer's thread stop every other buyer from opening one.
 *
 * Partial because every RFQ and quotation thread has `product: null`: a plain
 * unique index would read all of those nulls as duplicates of each other and
 * refuse to build at all on any database with two of them.
 *
 * SAFE TO RUN AGAIN. `createIndexes()` builds what the schema declares and the
 * collection lacks, and leaves an index that is already there alone. No
 * document is read, written or removed.
 *
 * CANNOT FAIL ON EXISTING DATA. Every conversation recorded before this change
 * has `product: null` and so falls outside the partial filter — the index
 * covers no existing row, which means there is no existing pair for it to find
 * in conflict.
 */
export const name = '024-product-conversation-index';

export const NEW_INDEX = 'one_conversation_per_buyer_seller_product';

export async function up({ logger }) {
  const { default: Conversation } = await import('../src/models/Conversation.js');

  const before = await Conversation.collection.indexes().catch(() => []);
  const already = before.some((index) => index.name === NEW_INDEX);

  await Conversation.createIndexes();

  const built = await Conversation.collection.indexes();
  const present = built.some((index) => index.name === NEW_INDEX);

  /**
   * Reported rather than asserted. A migration that silently did nothing is the
   * failure this logging exists to make visible: if the name is ever absent
   * afterwards, the model and this file have drifted apart.
   */
  logger.info('Indexes ensured: Conversation', {
    count: built.length,
    [NEW_INDEX]: present ? (already ? 'already present' : 'created') : 'MISSING',
    names: built.map((index) => index.name),
  });
}
