import mongoose from 'mongoose';
import { moneyField } from '../utils/money.js';
import { AD_EVENT_TYPE_VALUES } from '../constants/status.js';

/**
 * ==========================================================================
 *  AD EVENT — one impression or click, recorded once.
 * ==========================================================================
 *
 * THE UNIQUE INDEX IS THE WHOLE POINT
 * -----------------------------------
 * `{ campaign, eventId }` is unique, and every charge inserts here BEFORE it
 * touches the budget. A replayed click, a double-fired beacon, two instances
 * processing the same report — none of them can charge twice, because the
 * second insert is refused by the database rather than by an `if (alreadySeen)`
 * that both copies would pass.
 *
 * Same discipline as `PaymentEvent`, for the same reason: money moves.
 *
 * THE EVENT ID IS ISSUED BY THE SERVER, NOT THE CLIENT
 * ----------------------------------------------------
 * `eventId` is derived from the signed placement token the server minted when
 * it served the ad — `<placementId>:<type>`. A client cannot invent one,
 * cannot report an event for a placement it was never served, and cannot
 * report a click against somebody else's campaign to drain their budget.
 *
 * That last one is not hypothetical. An open `POST /ads/click` taking a
 * campaign id is a button that lets any visitor spend a competitor's budget.
 *
 * WHAT IS DELIBERATELY NOT STORED
 * -------------------------------
 * No viewer, no session, no IP, no user agent, no device fingerprint, no
 * referrer. An ad event records that a placement was seen or clicked and what
 * it cost — not who did it. There is nothing in this collection that
 * identifies a person, which is the only version of ad tracking worth
 * shipping without a much longer conversation about consent.
 */

const { Schema } = mongoose;

const adEventSchema = new Schema(
  {
    campaign: {
      type: Schema.Types.ObjectId,
      ref: 'SponsoredCampaign',
      required: true,
      index: true,
    },
    /** Denormalised so per-product reporting needs no join. */
    product: { type: Schema.Types.ObjectId, ref: 'Product', required: true },
    seller: { type: Schema.Types.ObjectId, ref: 'SellerProfile', required: true },

    type: { type: String, enum: AD_EVENT_TYPE_VALUES, required: true },

    /**
     * Server-issued. `<placementId>:<type>`, where placementId came out of the
     * signed token. See the header — a client never chooses this.
     */
    eventId: { type: String, required: true, trim: true },

    /**
     * What this event actually cost, in integer paise.
     *
     * Zero is a real and common value: an impression under CPC pricing is
     * recorded but not charged, and a click that arrived after the budget ran
     * out is recorded at zero rather than dropped — the record of the attempt
     * is worth keeping even when the money was not spent.
     */
    charge: moneyField({ required: true, default: 0 }),
    /** False when the budget could not cover it. Explains a zero charge. */
    charged: { type: Boolean, default: false },

    /** Which slot on the page. Reporting only; carries nothing about a viewer. */
    placement: { type: String, trim: true, maxlength: 40, default: null },

    at: { type: Date, default: Date.now },
  },
  { timestamps: { createdAt: true, updatedAt: false } },
);

/**
 * THE replay guard. Nothing else in this file matters as much as this line.
 */
adEventSchema.index(
  { campaign: 1, eventId: 1 },
  { unique: true, name: 'one_event_per_campaign_event_id' },
);
/** Per-campaign reporting over a period. */
adEventSchema.index({ campaign: 1, type: 1, at: -1 });
/** Per-product reporting across a seller's campaigns. */
adEventSchema.index({ product: 1, type: 1, at: -1 });
/** The seller's spend timeline. */
adEventSchema.index({ seller: 1, at: -1 });

adEventSchema.methods.toSellerJSON = function toSellerJSON() {
  return {
    id: this._id.toString(),
    campaignId: this.campaign.toString(),
    productId: this.product.toString(),
    type: this.type,
    charge: this.charge,
    charged: this.charged,
    placement: this.placement,
    at: this.at,
  };
};

const AdEvent = mongoose.models.AdEvent ?? mongoose.model('AdEvent', adEventSchema);

export default AdEvent;
