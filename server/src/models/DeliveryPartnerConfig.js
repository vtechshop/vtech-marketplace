import mongoose from 'mongoose';

/**
 * ==========================================================================
 *  DELIVERY PARTNER CONFIG — the courier a SELLER ships with. Person 2.
 * ==========================================================================
 *
 * One document per seller, never per order: the seller's chosen partner
 * applies to every retail and wholesale order they ship. Changing partner
 * replaces this document's contents; it does not touch shipments already
 * booked, which keep the carrier and tracking reference they were booked with.
 *
 * SECRETS
 * -------
 * `settings` holds the non-secret fields (an API user's email, a pickup
 * location name) and is shown back to the seller so they can see what is set.
 * `sealed` holds the secret fields, encrypted by
 * `services/shipping/credentialVault.js`. It is `select: false`, so no ordinary
 * read loads it, and `toSellerJSON` never includes it — the seller is only told
 * WHICH secrets are set (`secretKeys`), never their values.
 */

export const DELIVERY_PARTNER_STATUS = Object.freeze({
  NOT_CONNECTED: 'NOT_CONNECTED',
  CONNECTED: 'CONNECTED',
  FAILED: 'FAILED',
});

const { Schema } = mongoose;

const deliveryPartnerConfigSchema = new Schema(
  {
    seller: {
      type: Schema.Types.ObjectId,
      ref: 'SellerProfile',
      required: true,
      unique: true,
    },
    provider: { type: String, required: true, trim: true, maxlength: 40 },

    settings: { type: Map, of: String, default: {} },
    sealed: {
      type: new Schema(
        { iv: String, tag: String, data: String },
        { _id: false },
      ),
      select: false,
      default: null,
    },
    secretKeys: { type: [String], default: [] },

    status: {
      type: String,
      enum: Object.values(DELIVERY_PARTNER_STATUS),
      default: DELIVERY_PARTNER_STATUS.NOT_CONNECTED,
    },
    lastTestedAt: { type: Date, default: null },
    lastTestMessage: { type: String, trim: true, maxlength: 500, default: null },
    /** Pickup location names the partner reported at the last test. Not secret. */
    availablePickupLocations: { type: [String], default: [] },

    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  { timestamps: true },
);

deliveryPartnerConfigSchema.methods.toSellerJSON = function toSellerJSON(label) {
  return {
    provider: this.provider,
    providerLabel: label ?? this.provider,
    settings: Object.fromEntries(this.settings ?? []),
    secretsSet: [...this.secretKeys],
    status: this.status,
    lastTestedAt: this.lastTestedAt,
    lastTestMessage: this.lastTestMessage,
    availablePickupLocations: [...(this.availablePickupLocations ?? [])],
    updatedAt: this.updatedAt,
  };
};

const DeliveryPartnerConfig =
  mongoose.models.DeliveryPartnerConfig ??
  mongoose.model('DeliveryPartnerConfig', deliveryPartnerConfigSchema);

export default DeliveryPartnerConfig;
