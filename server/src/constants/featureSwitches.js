/**
 * ==========================================================================
 *  PLATFORM FEATURE SWITCHES (SaaS S2)
 * ==========================================================================
 *
 * One list, read by the settings model (its fields and defaults), the switch
 * service (what is on), the admin API (what an administrator sees) and the
 * tests. Adding a switch is adding an entry here, reviewed like any other
 * change to how the platform behaves.
 *
 * `key`     the name the admin API and the clients use. `subscriptions.enforced`
 *           keeps the dotted name the SaaS plan gives it.
 * `field`   where it is stored, under `PlatformSetting.features`.
 * `defaultEnabled`  what a platform that never touched the switch runs with.
 *           Sponsor Ads and Ask AI are ON, so existing deployments keep working
 *           exactly as they do today.
 * `available`  whether the feature exists yet. A switch for a feature that has
 *           not been built cannot be turned ON — a switch that shows ON and
 *           does nothing would mislead the administrator — and reads as OFF
 *           whatever is stored. Its slice flips this when it ships.
 *
 * TURNING A SWITCH OFF NEVER DELETES ANYTHING. It hides the feature or refuses
 * NEW use of it; the data stays.
 *
 * KEPT OUT OF THE SWITCHES ON PURPOSE: payments, refunds, settlement, payouts
 * and order fulfilment. Switching those off could strand customers' money.
 */

export const FEATURE_SWITCHES = Object.freeze(
  [
    {
      key: 'stores',
      field: 'stores',
      label: 'Seller stores',
      description: 'Each approved seller gets a store page at khirana.in/store/<name>.',
      offMeans: 'Store pages are not shown and store settings are hidden. Store data is kept.',
      defaultEnabled: false,
      available: false,
    },
    {
      key: 'storeDirectory',
      field: 'storeDirectory',
      label: 'Store directory',
      description: 'A public list of stores shoppers can browse.',
      offMeans: 'The store list is hidden.',
      defaultEnabled: false,
      available: false,
    },
    {
      key: 'storeBuilder',
      field: 'storeBuilder',
      label: 'Store builder',
      description: 'Sellers design their store page from sections and themes.',
      offMeans: 'Sellers get the basic store settings only (name, logo, about).',
      defaultEnabled: false,
      available: false,
    },
    {
      key: 'subscriptionPurchase',
      field: 'subscriptionPurchase',
      label: 'Subscription purchase',
      description: 'Sellers can buy and renew a store subscription.',
      offMeans: 'No new purchases or renewals. Periods already paid for still count.',
      defaultEnabled: false,
      available: false,
    },
    {
      key: 'subscriptions.enforced',
      field: 'subscriptionsEnforced',
      label: 'Subscription enforcement',
      description: 'What a seller may do depends on their subscription state.',
      offMeans: 'Nobody is restricted by subscription state.',
      defaultEnabled: false,
      available: false,
    },
    {
      key: 'storeStaff',
      field: 'storeStaff',
      label: 'Store staff',
      description: 'Store owners can invite staff to help run their store.',
      offMeans: 'No new invites. Existing members are kept but inactive.',
      defaultEnabled: false,
      available: false,
    },
    {
      /**
       * Gates NEW mixed carts only. A checkout already placed is paid,
       * delivered, refunded and settled whatever this says, so switching it off
       * strands nobody's money (see the note at the end of this header).
       *
       * Available since it shipped (PR #49), OFF until an administrator turns
       * it on. In production it cannot be turned on before migration 041 has
       * built the indexes its duplicate-payment protection relies on
       * (`requiresMigration`, checked by featureSwitches.service.js).
       */
      key: 'multiSellerCheckout',
      field: 'multiSellerCheckout',
      label: 'Multi-seller checkout',
      description:
        'Shoppers can buy from several sellers in one checkout: one payment, and a separate order for each seller.',
      offMeans:
        'A cart with items from more than one seller must be split into separate orders. Checkouts already placed carry on as before.',
      defaultEnabled: false,
      available: true,
      requiresMigration: '041-checkout-group-indexes',
    },
    {
      key: 'sponsorAds',
      field: 'sponsorAds',
      label: 'Sponsor Ads',
      description: 'Sponsored products and the monthly sponsored spaces on discovery pages.',
      offMeans:
        'No sponsored products or spaces are shown, and new campaigns, campaign submissions and bids are refused. Campaigns, bookings, payments and history are kept.',
      defaultEnabled: true,
      available: true,
    },
    {
      key: 'askAi',
      field: 'askAi',
      label: 'Ask AI',
      description:
        'The shoppers\u2019 support assistant. The deployment setting AI_ASSISTANT_PROVIDER must allow it as well.',
      offMeans:
        'The assistant says it is switched off and answers no questions. Usage history is kept.',
      defaultEnabled: true,
      available: true,
    },
    {
      key: 'vendorPlatformFee',
      field: 'vendorPlatformFee',
      label: 'Annual vendor platform fee',
      description:
        'Sellers pay VTECH an annual platform fee for selling access. Product payments, the 0% product commission and affiliate commission are unchanged.',
      offMeans:
        'No fee is charged and no seller loses selling access for an unpaid fee. Fee payments and history are kept.',
      defaultEnabled: false,
      available: true,
      requiresMigration: '042-vendor-platform-fee',
    },
  ].map((entry) => Object.freeze(entry)),
);

/** The keys, in display order. */
export const FEATURE_KEYS = Object.freeze(FEATURE_SWITCHES.map((entry) => entry.key));

/** Named keys, so code never spells a switch as a bare string. */
export const FEATURES = Object.freeze({
  STORES: 'stores',
  STORE_DIRECTORY: 'storeDirectory',
  STORE_BUILDER: 'storeBuilder',
  SUBSCRIPTION_PURCHASE: 'subscriptionPurchase',
  SUBSCRIPTIONS_ENFORCED: 'subscriptions.enforced',
  STORE_STAFF: 'storeStaff',
  MULTI_SELLER_CHECKOUT: 'multiSellerCheckout',
  SPONSOR_ADS: 'sponsorAds',
  ASK_AI: 'askAi',
  VENDOR_PLATFORM_FEE: 'vendorPlatformFee',
});

/** The definition for a key, or null for a name that is not a switch. */
export function featureSwitch(key) {
  return FEATURE_SWITCHES.find((entry) => entry.key === key) ?? null;
}
