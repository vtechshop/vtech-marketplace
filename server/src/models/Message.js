import mongoose from 'mongoose';
import { MESSAGE_STATUS, MESSAGE_STATUS_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  MESSAGE — one entry in a procurement conversation.
 * ==========================================================================
 *
 * ATTACHMENTS CARRY A publicId AND NO URL. THAT IS THE POINT.
 * -----------------------------------------------------------
 * B2B chat uploads land in `FOLDERS.CHAT_ATTACHMENTS`, which
 * `config/storage.js` lists in ALWAYS_PRIVATE: Cloudinary stores them as
 * `type: 'authenticated'` and no public URL exists to store. The field is
 * absent from this schema rather than merely unused — a nullable `url` column
 * on a private asset is an invitation for some future handler to populate it,
 * and one populated row is a permanent leak of a contract or a price list.
 *
 * A participant who wants to open a file asks the endpoint that checks
 * membership first and then mints a short-lived signed URL. The check comes
 * before the signature, always, because a signed URL is a bearer token: once
 * minted for the wrong person it cannot be recalled.
 *
 * SYSTEM MESSAGES
 * ---------------
 * "Quotation v2 submitted", "RFQ withdrawn" — written by the services, with no
 * sender. They give the thread continuity so a buyer returning after a week can
 * read what happened without cross-referencing three screens. `senderType`
 * SYSTEM is how the UI knows not to render them as someone speaking.
 *
 * MESSAGES ARE NOT EDITED
 * -----------------------
 * There is no edit endpoint and no `editedAt`. A negotiation thread whose
 * earlier messages can be changed is not evidence of anything, which is the
 * same reason `QuotationVersion` is append-only.
 */

const { Schema } = mongoose;

const attachmentSchema = new Schema(
  {
    /** The Cloudinary handle. NOT a URL — see the header. */
    publicId: { type: String, required: true, trim: true },
    filename: { type: String, trim: true, maxlength: 260, default: null },
    contentType: { type: String, trim: true, maxlength: 120, default: null },
    bytes: { type: Number, min: 0, default: null },
    resourceType: { type: String, default: 'image', trim: true },
  },
  { _id: true },
);

const messageSchema = new Schema(
  {
    conversation: {
      type: Schema.Types.ObjectId,
      ref: 'Conversation',
      required: true,
      index: true,
    },

    /** Null for SYSTEM messages, which nobody sent. */
    sender: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    senderType: { type: String, enum: ['BUYER', 'SELLER', 'SYSTEM'], required: true },

    type: {
      type: String,
      enum: ['TEXT', 'ATTACHMENT', 'SYSTEM'],
      default: 'TEXT',
    },

    body: { type: String, trim: true, maxlength: 4000, default: null },
    attachments: { type: [attachmentSchema], default: [] },

    status: {
      type: String,
      enum: MESSAGE_STATUS_VALUES,
      default: MESSAGE_STATUS.SENT,
    },

    /**
     * Who has read it. An array rather than a boolean because both parties read
     * independently, and a boolean would make "read" mean "read by somebody".
     */
    readBy: {
      type: [
        new Schema(
          {
            user: { type: Schema.Types.ObjectId, ref: 'User', required: true },
            at: { type: Date, default: Date.now },
          },
          { _id: false },
        ),
      ],
      default: [],
    },
  },
  { timestamps: true },
);

/** THE thread query: one conversation's messages, oldest first. */
messageSchema.index({ conversation: 1, createdAt: 1 });
/** Unread counting for a viewer, without scanning a whole thread. */
messageSchema.index({ conversation: 1, sender: 1, createdAt: -1 });

messageSchema.methods.isReadBy = function isReadBy(userId) {
  const id = userId?.toString();
  return this.readBy.some((entry) => entry.user.toString() === id);
};

/**
 * Rendered for one viewer.
 *
 * Attachments expose an id and a filename, never the publicId: a Cloudinary
 * handle is enough to construct a delivery URL against, so it stays on the
 * server. The client asks for a signed URL by attachment id.
 */
messageSchema.methods.toJSONFor = function toJSONFor(userId) {
  const id = userId?.toString();

  return {
    id: this._id.toString(),
    conversationId: this.conversation.toString(),
    senderType: this.senderType,
    mine: this.sender ? this.sender.toString() === id : false,
    type: this.type,
    body: this.body,
    attachments: this.attachments.map((attachment) => ({
      id: attachment._id.toString(),
      filename: attachment.filename,
      contentType: attachment.contentType,
      bytes: attachment.bytes,
    })),
    status: this.status,
    readByMe: this.readBy.some((entry) => entry.user.toString() === id),
    createdAt: this.createdAt,
  };
};

const Message = mongoose.models.Message ?? mongoose.model('Message', messageSchema);

export default Message;
