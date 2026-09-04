import mongoose from 'mongoose';
import { CONVERSATION_STATUS, CONVERSATION_STATUS_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  CONVERSATION — a procurement thread between one buyer and one seller.
 * ==========================================================================
 *
 * The BUYER opens it (from an RFQ or a quotation), so Person 1 owns model and
 * core service; Person 2 mounts the seller's inbox and reply endpoints on top.
 *
 * THIS IS NOT A CHAT PLATFORM
 * ---------------------------
 * There are exactly two parties, and the thread exists to discuss a specific
 * RFQ or quotation. No groups, no channels, no discovery, no message to a
 * stranger. Every conversation is reachable only from the procurement object it
 * belongs to, and `participants` is a two-element set rather than an open
 * membership list — which is what makes the access rule "are you one of these
 * two?" rather than a role check that has to be got right on every route.
 *
 * ACCESS IS BY MEMBERSHIP, NOT BY OWNERSHIP
 * -----------------------------------------
 * A conversation has two legitimate parties, so the generic
 * `requireSellerOwnership` (one owner field) is the wrong shape. Queries scope
 * on `participants.user`, so a non-participant's lookup returns nothing and the
 * answer is 404 — never 403, which would confirm the thread exists.
 *
 * ONE THREAD PER CONTEXT
 * ----------------------
 * The partial unique index below means an RFQ has at most one conversation.
 * Without it, two "Message seller" clicks produce two threads and half the
 * exchange goes missing from each.
 */

const { Schema } = mongoose;

const participantSchema = new Schema(
  {
    user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
    role: { type: String, enum: ['BUYER', 'SELLER'], required: true },
    /** Present for the seller side, so the thread can be shown per business. */
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', default: null },
    lastReadAt: { type: Date, default: null },
    unreadCount: { type: Number, default: 0, min: 0 },
  },
  { _id: false },
);

const conversationSchema = new Schema(
  {
    /**
     * What this thread is about. Exactly one of these is set at creation; a
     * conversation started from an RFQ keeps its `rfq` link after a quotation
     * appears, and gains the `quotation` link too.
     */
    rfq: { type: Schema.Types.ObjectId, ref: 'RFQ', default: null, index: true },
    quotation: { type: Schema.Types.ObjectId, ref: 'Quotation', default: null, index: true },

    buyer: { type: Schema.Types.ObjectId, ref: 'User', required: true, index: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true, index: true },

    participants: {
      type: [participantSchema],
      required: true,
      validate: {
        validator: (list) => Array.isArray(list) && list.length === 2,
        message: 'A procurement conversation has exactly two participants',
      },
    },

    subject: { type: String, trim: true, maxlength: 200, default: null },

    status: {
      type: String,
      enum: CONVERSATION_STATUS_VALUES,
      default: CONVERSATION_STATUS.ACTIVE,
    },

    lastMessageAt: { type: Date, default: null },
    lastMessagePreview: { type: String, trim: true, maxlength: 200, default: null },
    messageCount: { type: Number, default: 0, min: 0 },
  },
  {
    timestamps: true,
    toJSON: { virtuals: true },
    toObject: { virtuals: true },
  },
);

/** THE access query: "the threads I am in, most recent first." */
conversationSchema.index({ 'participants.user': 1, lastMessageAt: -1 });
conversationSchema.index({ buyer: 1, lastMessageAt: -1 });
conversationSchema.index({ seller: 1, lastMessageAt: -1 });

/**
 * One thread per RFQ. Partial, because a conversation opened from a quotation
 * has no RFQ link and a plain unique index would collide every one of those
 * nulls with every other.
 */
conversationSchema.index(
  { rfq: 1 },
  { unique: true, name: 'one_conversation_per_rfq', partialFilterExpression: { rfq: { $type: 'objectId' } } },
);

/** True when this user is one of the two parties. */
conversationSchema.methods.includesUser = function includesUser(userId) {
  const id = userId?.toString();
  return this.participants.some((participant) => participant.user.toString() === id);
};

conversationSchema.methods.participantFor = function participantFor(userId) {
  const id = userId?.toString();
  return this.participants.find((participant) => participant.user.toString() === id) ?? null;
};

/**
 * Rendered for one viewer.
 *
 * The unread count returned is the VIEWER'S, never the counterparty's — a
 * seller does not get to see whether the buyer has read them.
 */
conversationSchema.methods.toJSONFor = function toJSONFor(userId) {
  const me = this.participantFor(userId);
  const other = this.participants.find((participant) => participant.user.toString() !== userId?.toString());

  return {
    id: this._id.toString(),
    rfqId: this.rfq?.toString() ?? null,
    quotationId: this.quotation?.toString() ?? null,
    subject: this.subject,
    status: this.status,
    myRole: me?.role ?? null,
    counterpartyRole: other?.role ?? null,
    unreadCount: me?.unreadCount ?? 0,
    lastReadAt: me?.lastReadAt ?? null,
    lastMessageAt: this.lastMessageAt,
    lastMessagePreview: this.lastMessagePreview,
    messageCount: this.messageCount,
    createdAt: this.createdAt,
    updatedAt: this.updatedAt,
  };
};


/* ========================================================================== *
 * PHASE N3 — indexes that remove a MEASURED blocking sort
 *
 * Every list surface in this codebase had an index of the shape
 * `{ owner, status, createdAt }`. That serves the FILTERED view perfectly and
 * cannot serve the UNFILTERED one at all: with no `status` in the query,
 * `createdAt` is no longer a continuation of the index key pattern, so MongoDB
 * falls back to reading the owner's whole history and sorting it in memory.
 *
 * The unfiltered view is the one that opens by default. So the fast path was
 * the one nobody takes, and the screen everyone lands on was doing a blocking
 * SORT — invisible while a collection is small, and a HARD FAILURE rather than
 * a slowdown once the sorted set passes MongoDB's 32MB in-memory ceiling.
 *
 * Measured, per index, with explain() against Atlas. See migration 017.
 * ========================================================================== */

/**
 * The message inbox. The existing two-key index stopped at `lastMessageAt`,
 * but the query orders by `{ lastMessageAt, createdAt }` — the tie-break a
 * deterministic page needs — so the second sort key forced a blocking sort.
 * This index supersedes `participants.user_1_lastMessageAt_-1`, which is now
 * a redundant prefix; see migration 017 for why it is not dropped here.
 */
conversationSchema.index({ 'participants.user': 1, lastMessageAt: -1, createdAt: -1 }, { name: 'inbox_recent' });

const Conversation =
  mongoose.models.Conversation ?? mongoose.model('Conversation', conversationSchema);

export default Conversation;
