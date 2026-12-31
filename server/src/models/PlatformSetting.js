import mongoose from 'mongoose';
import { FEATURE_SWITCHES } from '../constants/featureSwitches.js';

/**
 * ==========================================================================
 *  PLATFORM SETTING — one document, for operational values only.
 * ==========================================================================
 *
 * SECRETS DO NOT LIVE HERE, AND THE SCHEMA IS HOW THAT IS ENFORCED
 * ----------------------------------------------------------------
 * This is a CLOSED schema with `strict: 'throw'`. There is no `Mixed` field, no
 * key-value bag, and no place to put an arbitrary name. A write that names a
 * field this schema does not declare throws rather than being silently dropped.
 *
 * That matters because the obvious design — `{ key, value }` rows an
 * administrator can add to — makes it a five-second job for somebody to move
 * `JWT_SECRET` or a payment webhook secret into a database table that the admin
 * UI renders, that backups copy, and that anyone with `platform:settings:read`
 * can see. Infrastructure credentials stay in the environment, where
 * `config/env.js` is the only thing that reads them.
 *
 * A SINGLETON, ADDRESSED BY A CONSTANT
 * ------------------------------------
 * One document, `key: 'platform'`, with a unique index. Not a collection of
 * rows: there is exactly one platform, and a second settings document would be
 * a silent question about which one is live.
 *
 * MAINTENANCE MODE IS REAL SERVER STATE
 * -------------------------------------
 * `maintenance.enabled` is read by middleware on the server, not by a banner in
 * the browser. A frontend-only switch stops nothing — the API is still open,
 * and anyone with curl walks straight past it.
 */

const { Schema } = mongoose;

/**
 * SaaS S2. One Boolean per switch, with the default the switch list gives it,
 * so the field set cannot drift from `constants/featureSwitches.js`. A document
 * written before this existed has no `features` at all and reads as the
 * defaults, so no migration is needed.
 */
const featureFields = Object.fromEntries(
  FEATURE_SWITCHES.map((entry) => [entry.field, { type: Boolean, default: entry.defaultEnabled }]),
);

/** The one document's key. A constant, never supplied by a request. */
export const SETTINGS_KEY = 'platform';

const platformSettingSchema = new Schema(
  {
    key: { type: String, required: true, unique: true, default: SETTINGS_KEY },

    /* --- Presentation ----------------------------------------------------- */

    platformName: { type: String, trim: true, maxlength: 120, default: 'Marketplace' },
    supportEmail: { type: String, trim: true, lowercase: true, maxlength: 200, default: null },

    /* --- Maintenance ------------------------------------------------------ */

    maintenance: {
      enabled: { type: Boolean, default: false },
      /** Shown to users who are turned away. Never an internal reason. */
      message: {
        type: String,
        trim: true,
        maxlength: 500,
        default: 'We are carrying out scheduled maintenance. Please try again shortly.',
      },
      enabledAt: { type: Date, default: null },
      enabledBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    },

    /* --- Operational limits ----------------------------------------------- */

    /**
     * Runtime-tunable operational values. Deliberately a small, closed set: a
     * number an administrator can change at 2am is a number that can take the
     * platform down, so each one earns its place.
     */
    limits: {
      /** Whether new sellers may register at all. */
      sellerRegistrationOpen: { type: Boolean, default: true },
      /**
       * RETIRED: nothing reads this. It defaulted to true and was never
       * enforced, so the value stored on a deployment says nothing about an
       * administrator's intent. `affiliateProgramme.open` below replaced it.
       * Kept in the schema only so documents that carry it still load.
       */
      affiliateRegistrationOpen: { type: Boolean, default: true },
      /** Sponsored slots on a listing page. Capped by ADS_MAX_SLOTS in env. */
      maxSponsoredSlots: { type: Number, min: 0, max: 10, default: 3 },
    },

    /* --- Sponsored space auctions ----------------------------------------- */

    /**
     * The monthly placement auction's own terms.
     *
     * HERE RATHER THAN IN CODE for the same reason the settlement rates are:
     * these decide what a vendor may bid and how long they have to pay, and a
     * number buried in a service is one nobody can change without a deploy or
     * explain the history of. HERE RATHER THAN IN `.env` because none of it is
     * a secret — the environment holds credentials, this holds policy.
     *
     * CHANGING THESE IS NOT RETROACTIVE. Each auction snapshots its own reserve
     * price when it is generated, so raising a floor tomorrow does not move the
     * floor under vendors already bidding.
     */
    spaceAuctions: {
      /**
       * How far a new bid must clear the standing one, in INTEGER PAISE.
       *
       * Default ₹100. An auction with no increment can be won by one paise and
       * degenerates into a race of tiny raises, which costs the platform
       * revenue and costs every bidder their attention.
       */
      minimumBidIncrement: {
        type: Number,
        default: 10_000,
        min: 0,
        validate: {
          validator: Number.isInteger,
          message: '{PATH} must be an integer number of paise, not a decimal',
        },
      },

      /**
       * Days before the month starts that bidding closes.
       *
       * Has to exceed the payment window below, or a winner could be awarded
       * with less time to pay than the policy promises them.
       */
      bidCloseLeadDays: { type: Number, default: 7, min: 1, max: 60 },

      /** Hours a winner has to settle before the slot passes to the next bidder. */
      winnerPaymentHours: { type: Number, default: 48, min: 1, max: 720 },

      /** How many future months of auctions the generator keeps open. */
      monthsAhead: { type: Number, default: 3, min: 1, max: 12 },
    },

    /* --- Settlement and payout (Phase K) ---------------------------------- */

    /**
     * The marketplace's own commercial terms.
     *
     * HERE RATHER THAN IN CODE because K11 is right: a percentage buried in a
     * service is a percentage nobody can find, nobody can change without a
     * deploy, and nobody can tell you the history of. Every value is explicit,
     * integer, and audited when it changes.
     *
     * HERE RATHER THAN IN `.env` because none of it is a secret. The
     * environment holds credentials; this holds policy. Mixing the two means
     * either policy needs a deploy or secrets become database rows.
     *
     * CHANGING THESE IS NOT RETROACTIVE. Every ledger entry snapshots the fee
     * rate it was settled at, so raising the fee tomorrow does not silently
     * reduce what a seller earned last month.
     */
    settlement: {
      /**
       * The platform's commission, in INTEGER BASIS POINTS. 1000 = 10%.
       *
       * Basis points rather than a percentage float for the same reason money
       * is paise: 10.5% cannot be represented exactly as a double, and a rate
       * that is 0.0000001 off compounds across every order.
       */
      platformFeeBasisPoints: {
        type: Number,
        default: 1000,
        min: 0,
        max: 10_000,
        validate: {
          validator: Number.isInteger,
          message: '{PATH} must be integer basis points (1000 = 10%), not a percentage',
        },
      },

      /**
       * PER-CHANNEL COMMISSION.
       *
       * A wholesale sale and a retail sale are not the same trade. B2B moves
       * larger volumes on thinner margins, and charging a retail percentage on
       * a pallet either prices the platform out of wholesale or overcharges
       * sellers on it. `Order.channel` has always recorded which one a sale
       * was; until now nothing read it when computing the fee.
       *
       * NULL MEANS "use platformFeeBasisPoints".
       *
       * That is what makes this safe to deploy onto a running platform: an
       * existing deployment has neither field set, so every order keeps
       * settling at exactly the rate it settled at yesterday. A split only
       * begins when an administrator sets one — deliberately, per channel.
       *
       * Changing either is NOT retroactive. Each `SettlementLedgerEntry`
       * carries the rate it was settled at, so a rate change tomorrow cannot
       * reduce what a seller earned last month.
       */
      b2cFeeBasisPoints: {
        type: Number,
        default: null,
        min: 0,
        max: 10_000,
        validate: {
          validator: (value) => value === null || Number.isInteger(value),
          message: '{PATH} must be integer basis points (1000 = 10%), not a percentage',
        },
      },

      b2bFeeBasisPoints: {
        type: Number,
        default: null,
        min: 0,
        max: 10_000,
        validate: {
          validator: (value) => value === null || Number.isInteger(value),
          message: '{PATH} must be integer basis points (1000 = 10%), not a percentage',
        },
      },

      /**
       * How long seller earnings stay HELD after delivery before becoming
       * payable. The return and dispute window: paying out before it closes
       * means chasing the money back afterwards.
       */
      sellerHoldDays: { type: Number, default: 7, min: 0, max: 180 },

      /**
       * The smallest payout worth making, in paise. Bank transfers cost money
       * and a ₹3 payout costs more to send than it is worth. Default ₹100.
       */
      minimumPayoutAmount: {
        type: Number,
        default: 10_000,
        min: 0,
        validate: {
          validator: Number.isInteger,
          message: '{PATH} must be an integer number of paise',
        },
      },

      /**
       * How long after a payout destination changes before it can be paid to.
       * The account-takeover defence: compromise a login, repoint the bank
       * details, collect the next payout. A cooling-off period means the real
       * seller sees the change notification first.
       */
      destinationChangeCoolingHours: { type: Number, default: 24, min: 0, max: 720 },

      /** Whether sellers may request their own payouts, or only admins may. */
      sellerPayoutRequestsOpen: { type: Boolean, default: true },

      /**
       * Whether a SUSPENDED seller may be paid out.
       *
       * An explicit policy rather than an accident, because K26 requires one.
       * Default false: suspension usually accompanies an investigation, and
       * money is easier to hold than to recover. Their earnings are untouched
       * either way — suspension never deletes a ledger entry.
       *
       * NOTE this governs ADMIN-initiated payouts only. A suspended seller
       * cannot reach the self-service route at all: `requireSellerContext`
       * refuses anything but an APPROVED account across the whole /vendor
       * surface, which is a Phase B rule and a more fundamental gate than this
       * one. Setting this to true does not reopen that door.
       */
      suspendedSellerPayoutsAllowed: { type: Boolean, default: false },
    },

    /* --- Cash on delivery ------------------------------------------------- */
    /**
     * Whether retail buyers may choose to pay the courier in cash, and up to
     * what order value.
     *
     * OFF by default: turning COD on commits the platform to handing goods
     * over before it has any money, so it is a decision an administrator makes
     * on purpose rather than one a deploy makes for them.
     *
     * `maxOrderAmount` is integer paise, like every amount on this platform.
     * `null` means no ceiling — an absence, not zero, so an administrator can
     * lift a limit without having to invent a large number.
     */
    cod: {
      enabled: { type: Boolean, default: false },
      maxOrderAmount: {
        type: Number,
        default: null,
        min: 1,
        validate: {
          validator: (value) => value === null || Number.isInteger(value),
          message: '{PATH} must be an integer number of paise',
        },
      },
    },

    /* --- Product AI auto-approval (Phase 3.5) ----------------------------- */

    /**
     * Whether a product whose AI review passes every gate is approved and
     * published by the server without waiting for an administrator. OFF by
     * default, and inert unless the deployment also allows it
     * (AI_AUTO_APPROVE_ALLOWED).
     *
     * `enabledAt` is when it was last turned ON. Only a review COMPLETED after
     * that moment may be auto-approved — turning it on never approves the
     * listings already waiting. Turning it off clears it, so turning it on again
     * starts a new window.
     */
    aiAutoApprove: {
      enabled: { type: Boolean, default: false },
      enabledAt: { type: Date, default: null },
      enabledBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    },

    /* --- Affiliate programme -------------------------------------------- */

    /**
     * Whether the Create Account page accepts affiliate applications.
     *
     * CLOSED by default, and closed until a Super Admin opens it: who pays the
     * commission and the programme's policy are business decisions, and a
     * deploy must never open a programme nobody has decided to run. The admin
     * API still calls this `limits.affiliateRegistrationOpen`, so the existing
     * switch drives it — but it is stored HERE, under a new name, so a value
     * the retired field happened to hold cannot open it by accident.
     *
     * Closing it stops new applications only. Existing affiliates, pending
     * reviews and earned commission are untouched.
     */
    affiliateProgramme: {
      open: { type: Boolean, default: false },
      changedAt: { type: Date, default: null },
      changedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    },

    /**
     * Phase 3 — business buyer verification.
     *
     * `enforced` OFF (the default) keeps today's behaviour exactly: the old
     * self-upgrade to business buyer still works and no wholesale action is
     * checked against an application. ON applies the new rules. The safe order
     * is: run migration 031, review the notice, THEN switch it on.
     *
     * PAN and GST certificate are always required whatever
     * `requiredDocumentTypes` holds — the service adds them back. Numbers that
     * are null mean "not decided": no cooldown, no cap, never auto-delete.
     */
    b2bVerification: {
      enforced: { type: Boolean, default: false },
      requiredDocumentTypes: { type: [String], default: () => ['PAN_CARD', 'GST_CERTIFICATE'] },
      optionalDocumentTypes: {
        type: [String],
        default: () => [
          'PARTNERSHIP_DEED',
          'UDYAM_CERTIFICATE',
          'SHOP_ESTABLISHMENT_LICENCE',
          'TRADE_LICENCE',
          'INCORPORATION_CERTIFICATE',
        ],
      },
      acceptMaskedAadhaar: { type: Boolean, default: false },
      reapplyCooldownDays: { type: Number, default: null, min: 0 },
      maxApplicationsPerAccount: { type: Number, default: null, min: 1 },
      documentRetentionDays: { type: Number, default: null, min: 1 },
      changedAt: { type: Date, default: null },
      changedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    },

    /* --- Annual vendor platform fee ------------------------------------ */

    /**
     * The annual fee a vendor pays VTECH for selling access. Collected through
     * the gateway into VTECH's own account, never split. NOT the product
     * commission (`settlement.platformFeeBasisPoints`, which is 0%): a
     * different charge with a confusingly similar old name.
     *
     * Only read while the `vendorPlatformFee` feature switch is on. Written
     * only by `platformFee.service.js::updateSettings`, which audits it.
     */
    vendorPlatformFee: {
      /** Integer paise. ₹5,000. */
      annualAmount: {
        type: Number,
        default: 500_000,
        min: 100,
        max: 100_000_000,
        validate: {
          validator: Number.isInteger,
          message: '{PATH} must be an integer number of paise, not a decimal',
        },
      },
      periodMonths: { type: Number, default: 12, min: 1, max: 36 },
      /** Days before `paidThrough` that renewal opens and reminders begin. */
      renewalWindowDays: { type: Number, default: 30, min: 1, max: 120 },
      /** Days after `paidThrough` the seller may still sell. */
      graceDays: { type: Number, default: 10, min: 0, max: 60 },
      /**
       * When sellers who have NEVER paid must first pay by. Existing sellers are
       * not lapsed the moment the switch goes on: they sell until this date
       * plus the grace period. Null means "no date set yet": nobody who never
       * paid is lapsed until an admin sets one.
       */
      firstDueAt: { type: Date, default: null },
      /**
       * A seller approved AFTER `firstDueAt` gets this many days from approval
       * to make the first payment.
       */
      newSellerWindowDays: { type: Number, default: 7, min: 0, max: 120 },
      changedAt: { type: Date, default: null },
      changedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
    },

    /* --- Feature switches (SaaS S2) ------------------------------------- */

    /**
     * Which platform features are on. Read through
     * `services/featureSwitches.service.js` and written only by its
     * `setFeature`, which audits every change. Off never deletes data.
     */
    features: featureFields,

    updatedBy: { type: Schema.Types.ObjectId, ref: 'User', default: null },
  },
  {
    timestamps: true,
    /**
     * THROW, not the default silent strip.
     *
     * A write carrying `jwtSecret` or `mongoUri` must fail loudly rather than
     * be quietly ignored — the loud failure is what surfaces the mistake in a
     * test or a log instead of leaving somebody believing it was saved.
     */
    strict: 'throw',
    minimize: false,
  },
);

/**
 * The settings the whole platform reads.
 *
 * Never returns null: an absent document means defaults, and a caller that had
 * to handle "no settings yet" would end up scattering fallbacks. Read-only —
 * `platformSettings.service.js` owns every write.
 */
platformSettingSchema.statics.current = async function current() {
  const existing = await this.findOne({ key: SETTINGS_KEY });
  if (existing) return existing;

  // `upsert` rather than `create`, so two concurrent first reads on a cold
  // deployment cannot both insert and collide on the unique index.
  return this.findOneAndUpdate(
    { key: SETTINGS_KEY },
    { $setOnInsert: { key: SETTINGS_KEY } },
    { upsert: true, new: true, setDefaultsOnInsert: true },
  );
};

/**
 * What an administrator sees.
 *
 * There is nothing to redact, because there is nothing sensitive in the schema
 * — which is the design, not an oversight. `key` is not exposed: it is an
 * internal addressing constant and showing it invites somebody to try changing
 * it.
 */
platformSettingSchema.methods.toAdminJSON = function toAdminJSON() {
  return {
    platformName: this.platformName,
    supportEmail: this.supportEmail,
    maintenance: {
      enabled: this.maintenance?.enabled ?? false,
      message: this.maintenance?.message ?? null,
      enabledAt: this.maintenance?.enabledAt ?? null,
    },
    limits: {
      sellerRegistrationOpen: this.limits?.sellerRegistrationOpen ?? true,
      // Stored as `affiliateProgramme.open`; see the schema note.
      affiliateRegistrationOpen: this.affiliateProgramme?.open ?? false,
      maxSponsoredSlots: this.limits?.maxSponsoredSlots ?? 3,
    },
    /**
     * Phase K. Commercial policy, not a secret — see the schema note. An
     * administrator seeing the fee rate here is seeing the same number the
     * settlement service reads a millisecond later.
     */
    settlement: {
      platformFeeBasisPoints: this.settlement?.platformFeeBasisPoints ?? 1000,
      b2cFeeBasisPoints: this.settlement?.b2cFeeBasisPoints ?? null,
      b2bFeeBasisPoints: this.settlement?.b2bFeeBasisPoints ?? null,
      sellerHoldDays: this.settlement?.sellerHoldDays ?? 7,
      minimumPayoutAmount: this.settlement?.minimumPayoutAmount ?? 10_000,
      destinationChangeCoolingHours: this.settlement?.destinationChangeCoolingHours ?? 24,
      sellerPayoutRequestsOpen: this.settlement?.sellerPayoutRequestsOpen ?? true,
      suspendedSellerPayoutsAllowed: this.settlement?.suspendedSellerPayoutsAllowed ?? false,
    },
    cod: {
      enabled: this.cod?.enabled ?? false,
      maxOrderAmount: this.cod?.maxOrderAmount ?? null,
    },
    aiAutoApprove: {
      enabled: this.aiAutoApprove?.enabled ?? false,
      enabledAt: this.aiAutoApprove?.enabledAt ?? null,
    },
    b2bVerification: {
      enforced: this.b2bVerification?.enforced ?? false,
      requiredDocumentTypes: [...(this.b2bVerification?.requiredDocumentTypes ?? ['PAN_CARD', 'GST_CERTIFICATE'])],
      optionalDocumentTypes: [...(this.b2bVerification?.optionalDocumentTypes ?? [])],
      acceptMaskedAadhaar: this.b2bVerification?.acceptMaskedAadhaar ?? false,
      reapplyCooldownDays: this.b2bVerification?.reapplyCooldownDays ?? null,
      maxApplicationsPerAccount: this.b2bVerification?.maxApplicationsPerAccount ?? null,
      documentRetentionDays: this.b2bVerification?.documentRetentionDays ?? null,
      changedAt: this.b2bVerification?.changedAt ?? null,
    },
    updatedAt: this.updatedAt,
  };
};

/** The subset a turned-away visitor may see. Message only — nothing else. */
platformSettingSchema.methods.toPublicJSON = function toPublicJSON() {
  return {
    platformName: this.platformName,
    maintenance: {
      enabled: this.maintenance?.enabled ?? false,
      message: this.maintenance?.enabled ? this.maintenance.message : null,
    },
  };
};

const PlatformSetting =
  mongoose.models.PlatformSetting ??
  mongoose.model('PlatformSetting', platformSettingSchema);

export default PlatformSetting;
