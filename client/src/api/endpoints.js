/**
 * Every API path in one file.
 *
 * Components and hooks import from here instead of writing URL strings inline,
 * so a backend route change is a single edit and a typo is a build-time
 * reference error rather than a runtime 404.
 */

/**
 * The notification surface is the same six paths under four prefixes, because
 * the server mounts one router four times. Building them from a base keeps that
 * fact visible and means a change lands once rather than in four copies.
 */
const notificationPaths = (base) => ({
  list: base,
  unreadCount: `${base}/unread-count`,
  readAll: `${base}/read-all`,
  read: (id) => `${base}/${id}/read`,
  preferences: `${base}/preferences`,
});

export const ENDPOINTS = Object.freeze({
  health: '/health',

  auth: {
    register: '/auth/register',
    // Public: whether "Affiliate" can be chosen on Create Account right now.
    registrationOptions: '/auth/registration-options',
    login: '/auth/login',
    refresh: '/auth/refresh',
    logout: '/auth/logout',
    logoutAll: '/auth/logout-all',
    changePassword: '/auth/change-password',
    forgotPassword: '/auth/forgot-password',
    resetPassword: '/auth/reset-password',
    me: '/auth/me',
  },

  users: {
    me: '/users/me',
    list: '/users',
    byId: (userId) => `/users/${userId}`,
  },

  // --- DEMAND side, Person 1 ---
  catalog: {
    home: '/catalog/home',
    // The Home banners a shopper sees, in order — the same list the app uses.
    banners: '/catalog/banners',
    facets: '/catalog/facets',
    products: '/catalog/products',
    categories: '/catalog/categories',
    productById: (productId) => `/catalog/products/${productId}`,

    // Phase M — discovery. `/search` is the richer surface: relevance ranking,
    // category descendants, availability, and sponsored placements returned in
    // a SEPARATE field from the organic results.
    search: '/catalog/search',
    searchFacets: '/catalog/search/facets',
    categoryTree: '/catalog/categories/tree',
    // The Categories page: the whole tree, with counts and a picture for each.
    categoryBrowse: '/catalog/categories/browse',
    discover: '/catalog/discover',
    related: (productId) => `/catalog/products/${productId}/related`,
    // A product's reviews and rating summary — public, like the product.
    productReviews: (productId) => `/catalog/products/${productId}/reviews`,
  },

  // "Ask AI": signed-in customers' support assistant.
  support: {
    assistant: '/support/assistant',
    assistantMessages: '/support/assistant/messages',
  },

  customer: {
    notifications: notificationPaths('/customer/notifications'),
    orders: {
      base: '/customer/orders',
      checkoutSummary: '/customer/orders/checkout-summary',
      byId: (orderId) => `/customer/orders/${orderId}`,
      cancel: (orderId) => `/customer/orders/${orderId}/cancel`,
      // Phase O. The retail counterpart of the B2B confirm-delivery. Without it
      // a retail order could be shipped but never marked delivered — and
      // delivery is what triggers settlement.
      confirmDelivery: (orderId) => `/customer/orders/${orderId}/confirm-delivery`,
      initiatePayment: (orderId) => `/customer/orders/${orderId}/payment/initiate`,
      // Cash on delivery: the server says whether it is offered, and takes the choice.
      paymentOptions: (orderId) => `/customer/orders/${orderId}/payment-options`,
      cashOnDelivery: (orderId) => `/customer/orders/${orderId}/cod`,
      // One invoice per seller, issued once the order has shipped; the link opens its PDF.
      invoices: (orderId) => `/customer/orders/${orderId}/invoices`,
      invoiceLink: (orderId, invoiceId) => `/customer/orders/${orderId}/invoices/${invoiceId}/link`,
      // Retail 7-day replacement requests on one order (docs/REPLACEMENTS_API.md).
      replacements: (orderId) => `/customer/orders/${orderId}/replacements`,
    },
    // A multi-seller checkout: one payment, an order per seller. Paying, verifying
    // and cancelling an open payment use `payments` below with the id it returns.
    checkouts: {
      byId: (checkoutId) => `/customer/checkouts/${checkoutId}`,
      paymentOptions: (checkoutId) => `/customer/checkouts/${checkoutId}/payment-options`,
      payments: (checkoutId) => `/customer/checkouts/${checkoutId}/payments`,
      cashOnDelivery: (checkoutId) => `/customer/checkouts/${checkoutId}/cod`,
    },
    // The customer's own replacement requests, across orders; photos go up first.
    replacements: {
      base: '/customer/replacements',
      byId: (id) => `/customer/replacements/${id}`,
      evidence: '/customer/replacements/evidence',
    },

    // Phase E. The order-scoped initiate above and `payments.base` below reach
    // the same service; the first is convenient from an order screen, the
    // second is the payment surface proper.
    // Phase F. The buyer half of B2B procurement; the supplier half lives under
    // `vendor.b2b`. Both reach the same core services.
    b2b: {
      // The wholesale catalogue: B2B-visible listings with the retail
      // configuration withheld. Discovery and the RFQ product picker read it.
      products: '/customer/b2b/products',
      productById: (id) => `/customer/b2b/products/${id}`,
      // The Wholesale Home's banners — signed in, like the catalogue.
      banners: '/customer/b2b/banners',
      // Adds the business buyer role to the SIGNED-IN account. Takes no body.
      register: '/customer/b2b/register',
      // Phase 3 — the caller's own business buyer application.
      application: '/customer/b2b/application',
      applicationDocuments: '/customer/b2b/application/documents',
      applicationDocument: (id) => `/customer/b2b/application/documents/${id}`,
      applicationDocumentLink: (id) => `/customer/b2b/application/documents/${id}/link`,
      submitApplication: '/customer/b2b/application/submit',
      rfqs: '/customer/b2b/rfqs',
      rfqSummary: '/customer/b2b/rfqs/summary',
      rfqById: (id) => `/customer/b2b/rfqs/${id}`,
      submitRfq: (id) => `/customer/b2b/rfqs/${id}/submit`,
      withdrawRfq: (id) => `/customer/b2b/rfqs/${id}/withdraw`,
      answerClarification: (id) => `/customer/b2b/rfqs/${id}/clarifications/answer`,
      quotations: '/customer/b2b/quotations',
      quotationById: (id) => `/customer/b2b/quotations/${id}`,
      compare: (rfqId) => `/customer/b2b/quotations/compare/${rfqId}`,
      counter: (id) => `/customer/b2b/quotations/${id}/counter`,
      accept: (id) => `/customer/b2b/quotations/${id}/accept`,
      reject: (id) => `/customer/b2b/quotations/${id}/reject`,
      conversations: '/customer/b2b/conversations',
      conversationById: (id) => `/customer/b2b/conversations/${id}`,
      messages: (id) => `/customer/b2b/conversations/${id}/messages`,
      readConversation: (id) => `/customer/b2b/conversations/${id}/read`,

      // Phase G — order tracking, fulfilment and disputes, buyer side.
      orders: '/customer/b2b/orders',
      orderById: (id) => `/customer/b2b/orders/${id}`,
      shipment: (orderId, shipmentId) =>
        `/customer/b2b/orders/${orderId}/shipments/${shipmentId}`,
      cancelOrder: (id) => `/customer/b2b/orders/${id}/cancel`,
      confirmDelivery: (id) => `/customer/b2b/orders/${id}/confirm-delivery`,
      requestRefund: (id) => `/customer/b2b/orders/${id}/refund-request`,
      disputes: '/customer/b2b/disputes',
      disputeById: (id) => `/customer/b2b/disputes/${id}`,
      disputeResponses: (id) => `/customer/b2b/disputes/${id}/responses`,
      withdrawDispute: (id) => `/customer/b2b/disputes/${id}/withdraw`,
    },

    payments: {
      base: '/customer/payments',
      byId: (paymentId) => `/customer/payments/${paymentId}`,
      verify: (paymentId) => `/customer/payments/${paymentId}/verify`,
      cancel: (paymentId) => `/customer/payments/${paymentId}/cancel`,
    },
    cart: {
      base: '/customer/cart',
      items: '/customer/cart/items',
      itemById: (itemId) => `/customer/cart/items/${itemId}`,
    },
    // Writing a review, and whether this customer may.
    reviews: {
      eligibility: (productId) => `/customer/reviews/products/${productId}/eligibility`,
      create: (productId) => `/customer/reviews/products/${productId}`,
    },
    wishlist: {
      base: '/customer/wishlist',
      status: (productId) => `/customer/wishlist/${productId}/status`,
      moveToCart: (productId) => `/customer/wishlist/${productId}/move-to-cart`,
      byProductId: (productId) => `/customer/wishlist/${productId}`,
    },
    addresses: {
      list: '/customer/addresses',
      create: '/customer/addresses',
      byId: (addressId) => `/customer/addresses/${addressId}`,
      setDefault: (addressId) => `/customer/addresses/${addressId}/default`,
      // A draft address for "Use current location" — saves nothing.
      reverseGeocode: '/customer/addresses/reverse-geocode',
    },
  },

  // --- SUPPLY and PLATFORM side, Person 2 ---
  // Phase H — the affiliate programme. Person 2.
  // Phase I — sponsored placement. Public serving and event reporting; campaign
  // management lives under vendor.ads and admin.ads and is never public.
  ads: {
    sponsored: '/ads/sponsored',
    events: '/ads/events',
  },

  // The fixed-placement sponsored spaces — public and read only. A separate
  // system from the campaign placements above; see useSpaces.js.
  spaces: {
    home: '/spaces/home',
    category: (categoryId) => `/spaces/category/${categoryId}`,
  },

  // SaaS S3. Which feature switches are on (`{ key: boolean }`), public, so a
  // screen whose feature is off can stay hidden. The server enforces anyway.
  platform: {
    features: '/platform/features',
  },

  // SaaS S4a. Published seller stores, as shoppers see them. Public.
  stores: {
    bySlug: (slug) => `/stores/${encodeURIComponent(slug)}`,
    products: (slug) => `/stores/${encodeURIComponent(slug)}/products`,
    // S4b. One product by its store handle (or id); the directory (own switch).
    product: (slug, ref) => `/stores/${encodeURIComponent(slug)}/products/${encodeURIComponent(ref)}`,
    directory: '/stores',
    // S6c. A collection's page (by handle, or id), and the About and Contact pages.
    collection: (slug, ref) => `/stores/${encodeURIComponent(slug)}/collections/${encodeURIComponent(ref)}`,
    page: (slug, page) => `/stores/${encodeURIComponent(slug)}/pages/${encodeURIComponent(page)}`,
  },

  affiliate: {
    notifications: notificationPaths('/affiliate/notifications'),
    me: '/affiliate/me',
    dashboard: '/affiliate/dashboard',
    referrals: '/affiliate/referrals',
    commissions: '/affiliate/commissions',
    commissionById: (id) => `/affiliate/commissions/${id}`,
    attribute: '/affiliate/attribute',

    // Phase K — the affiliate's own payouts. Separate from seller money all
    // the way down; see the controller.
    payouts: '/affiliate/payouts',
    payoutBalance: '/affiliate/payouts/balance',
    payoutHistory: '/affiliate/payouts/history',
    payoutById: (id) => `/affiliate/payouts/${id}`,
    payoutDestination: '/affiliate/payouts/destination',
  },

  vendor: {
    notifications: notificationPaths('/vendor/notifications'),

    // SaaS S3. The seller's own store (a DRAFT until store pages ship).
    store: {
      root: '/vendor/store',
      slugCheck: '/vendor/store/slug-check',
      slug: '/vendor/store/slug',
      media: (kind) => `/vendor/store/media/${kind}`,
      publish: '/vendor/store/publish',
      pause: '/vendor/store/pause',
      // S5. A live store asks an administrator for a new address (DELETE withdraws).
      slugRequest: '/vendor/store/slug-request',
      // S6a. What the store still needs before it opens; its page design.
      readiness: '/vendor/store/readiness',
      design: {
        root: '/vendor/store/design',
        theme: '/vendor/store/design/theme',
        preview: '/vendor/store/design/theme/preview',
        publish: '/vendor/store/design/publish',
        discard: '/vendor/store/design/discard',
        revisions: '/vendor/store/design/revisions',
        restore: (version) => `/vendor/store/design/revisions/${version}/restore`,
        // S6b. The home page's sections, pictures for them, the owner's draft
        // preview, and hand-picked collections.
        sections: '/vendor/store/design/sections',
        images: '/vendor/store/design/images',
        draftPreview: '/vendor/store/design/preview',
        collections: '/vendor/store/design/collections',
        collection: (id) => `/vendor/store/design/collections/${id}`,
        // S6c. The header and footer menus, and the About page.
        navigation: '/vendor/store/design/navigation',
        pages: '/vendor/store/design/pages',
      },
    },

    // Phase I — the supplier's advertising desk.
    ads: {
      campaigns: '/vendor/ads/campaigns',
      campaignById: (id) => `/vendor/ads/campaigns/${id}`,
      submit: (id) => `/vendor/ads/campaigns/${id}/submit`,
      pause: (id) => `/vendor/ads/campaigns/${id}/pause`,
      resume: (id) => `/vendor/ads/campaigns/${id}/resume`,
      end: (id) => `/vendor/ads/campaigns/${id}/end`,
      reopen: (id) => `/vendor/ads/campaigns/${id}/reopen`,
      report: (id) => `/vendor/ads/campaigns/${id}/report`,
    },

    // Fixed-placement monthly auction, beside the campaigns above: what this
    // vendor won, and paying for it.
    adBookings: '/vendor/ad-bookings',
    adBookingById: (id) => `/vendor/ad-bookings/${id}`,
    payAdBooking: (id) => `/vendor/ad-bookings/${id}/payments`,
    adBookingPayments: (id) => `/vendor/ad-bookings/${id}/payments`,
    adPaymentById: (id) => `/vendor/ad-bookings/payments/${id}`,

    // The annual platform fee: the seller's state, paying it and the history.
    // No amount is ever sent: the server reads it from its settings.
    platformFee: '/vendor/platform-fee',
    payPlatformFee: '/vendor/platform-fee/payments',
    platformFeePayment: (id) => `/vendor/platform-fee/payments/${id}`,
    verifyPlatformFeePayment: (id) => `/vendor/platform-fee/payments/${id}/verify`,
    adBookingContent: (id) => `/vendor/ad-bookings/${id}/content`,
    submitAdContent: (id) => `/vendor/ad-bookings/${id}/content/submit`,

    // The monthly auctions themselves: what is open, and bidding on it. Bidder
    // identity never appears on these — the amount only.
    adAuctions: '/vendor/ad-auctions',
    adAuctionById: (id) => `/vendor/ad-auctions/${id}`,
    placeAdBid: (id) => `/vendor/ad-auctions/${id}/bids`,
    myAdBids: '/vendor/ad-auctions/bids',

    // Phase F — the supplier's procurement desk.
    b2b: {
      rfqs: '/vendor/b2b/rfqs',
      rfqSummary: '/vendor/b2b/rfqs/summary',
      rfqById: (id) => `/vendor/b2b/rfqs/${id}`,
      clarify: (id) => `/vendor/b2b/rfqs/${id}/clarifications`,
      responding: (id) => `/vendor/b2b/rfqs/${id}/responding`,
      rejectRfq: (id) => `/vendor/b2b/rfqs/${id}/reject`,
      createQuotation: (rfqId) => `/vendor/b2b/rfqs/${rfqId}/quotations`,
      quotations: '/vendor/b2b/quotations',
      quotationById: (id) => `/vendor/b2b/quotations/${id}`,
      submitQuotation: (id) => `/vendor/b2b/quotations/${id}/submit`,
      reviseQuotation: (id) => `/vendor/b2b/quotations/${id}/revise`,
      withdrawQuotation: (id) => `/vendor/b2b/quotations/${id}/withdraw`,
      acceptCounter: (id) => `/vendor/b2b/quotations/${id}/accept-counter`,
      declineQuotation: (id) => `/vendor/b2b/quotations/${id}/decline`,
      conversations: '/vendor/b2b/conversations',
      conversationById: (id) => `/vendor/b2b/conversations/${id}`,
      messages: (id) => `/vendor/b2b/conversations/${id}/messages`,
      readConversation: (id) => `/vendor/b2b/conversations/${id}/read`,

      // Phase G — fulfilment, shipments and disputes, supplier side.
      orders: '/vendor/b2b/orders',
      orderById: (id) => `/vendor/b2b/orders/${id}`,
      process: (id) => `/vendor/b2b/orders/${id}/process`,
      readyToShip: (id) => `/vendor/b2b/orders/${id}/ready-to-ship`,
      cancelOrder: (id) => `/vendor/b2b/orders/${id}/cancel`,
      confirmDelivery: (id) => `/vendor/b2b/orders/${id}/confirm-delivery`,
      collectCash: (id) => `/vendor/b2b/orders/${id}/cod/collect`,
      // This seller's own invoice on the order — never another seller's.
      orderInvoice: (id) => `/vendor/b2b/orders/${id}/invoice`,
      orderInvoiceLink: (id) => `/vendor/b2b/orders/${id}/invoice/link`,
      shipments: (id) => `/vendor/b2b/orders/${id}/shipments`,
      ship: (orderId, shipmentId) =>
        `/vendor/b2b/orders/${orderId}/shipments/${shipmentId}/ship`,
      trackingEvents: (orderId, shipmentId) =>
        `/vendor/b2b/orders/${orderId}/shipments/${shipmentId}/events`,
      // The seller's own delivery partner — one per seller, every order.
      deliveryPartner: '/vendor/b2b/delivery-partner',
      deliveryPartnerTest: '/vendor/b2b/delivery-partner/test',
      bookShipment: (id) => `/vendor/b2b/orders/${id}/shipments/book`,
      disputes: '/vendor/b2b/disputes',
      disputeById: (id) => `/vendor/b2b/disputes/${id}`,
      disputeResponses: (id) => `/vendor/b2b/disputes/${id}/responses`,
    },
    register: '/vendor/register',
    me: '/vendor/me',
    profile: '/vendor/profile',
    // Billing & Invoice Details — the signed-in seller's own; no id in the path.
    billing: '/vendor/billing',
    billingLogo: '/vendor/billing/logo',
    billingSignature: '/vendor/billing/signature',
    channels: '/vendor/channels',
    dashboard: '/vendor/dashboard',
    documents: '/vendor/documents',
    documentLink: (documentId) => `/vendor/documents/${documentId}/link`,
    documentById: (documentId) => `/vendor/documents/${documentId}`,
    submitVerification: '/vendor/verification/submit',
    products: '/vendor/products',
    productById: (id) => `/vendor/products/${id}`,
    productChannel: (id, channel) => `/vendor/products/${id}/channels/${channel}`,
    productSubmit: (id) => `/vendor/products/${id}/submit`,
    productStatus: (id) => `/vendor/products/${id}/status`,
    productMedia: (id) => `/vendor/products/${id}/media`,
    // Phase K — settlement statement, payable balance, payouts, destination.
    settlements: '/vendor/settlements',
    settlementBalance: '/vendor/settlements/balance',
    settlementHistory: '/vendor/settlements/history',
    // Sales Cashfree Easy Split settled to the seller directly (not the payout balance).
    settlementGateway: '/vendor/settlements/gateway',
    payouts: '/vendor/payouts',
    payoutById: (id) => `/vendor/payouts/${id}`,
    payoutDestination: '/vendor/payouts/destination',
    // Cashfree Easy Split vendor onboarding: status, submit, re-check.
    easySplit: '/vendor/payouts/easy-split',
    easySplitRefresh: '/vendor/payouts/easy-split/refresh',

    // Phase M — typeahead for forms that used to want a raw ObjectId. The
    // picker lists only what this vendor owns; it authorises nothing.
    pickProducts: '/vendor/pickers/products',
    pickCategories: '/vendor/pickers/categories',
    /**
     * Add a category the product form is missing. CREATE ONLY — there is no
     * vendor path that renames, moves or removes one; that is the admin
     * surface under `admin.categories`, behind a different permission.
     */
    categories: '/vendor/categories',
    /** The seller's own category requests still waiting for an administrator. */
    categoryRequests: '/vendor/categories/requests',

    inventory: '/vendor/inventory',
    inventoryByProduct: (id) => `/vendor/inventory/${id}`,
    inventoryAdjust: (id) => `/vendor/inventory/${id}/adjust`,
    inventorySettings: (id) => `/vendor/inventory/${id}/settings`,

    // Retail replacement requests for this seller's own order lines.
    replacements: '/vendor/replacements',
    replacementById: (id) => `/vendor/replacements/${id}`,
    replacementStatus: (id) => `/vendor/replacements/${id}/status`,
  },

  admin: {
    sellers: '/admin/sellers',
    // The annual vendor platform fee.
    platformFee: {
      settings: '/admin/platform-fee/settings',
      sellers: '/admin/platform-fee/sellers',
      seller: (id) => `/admin/platform-fee/sellers/${id}`,
      waive: (id) => `/admin/platform-fee/sellers/${id}/waive`,
      extend: (id) => `/admin/platform-fee/sellers/${id}/extend`,
      firstDue: (id) => `/admin/platform-fee/sellers/${id}/first-due`,
      payments: '/admin/platform-fee/payments',
      refund: (id) => `/admin/platform-fee/payments/${id}/refund`,
      revenue: '/admin/platform-fee/revenue',
    },
    verificationQueue: '/admin/sellers/verifications',
    /** Read-only. PAN masked; the signature only as a short-lived preview. */
    sellerBilling: (sellerId) => `/admin/sellers/${sellerId}/billing`,
    verificationById: (id) => `/admin/sellers/verifications/${id}`,
    reviewVerification: (id) => `/admin/sellers/verifications/${id}/review`,
    sellerSuspension: (sellerId) => `/admin/sellers/${sellerId}/suspension`,
    pendingProducts: '/admin/products/pending',
    productById: (id) => `/admin/products/${id}`,
    reviewProduct: (id) => `/admin/products/${id}/review`,
    // Every listing, across sellers; one taken down or put back (Task 5).
    products: '/admin/products',
    suspendProduct: (id) => `/admin/products/${id}/suspend`,
    reinstateProduct: (id) => `/admin/products/${id}/reinstate`,
    categories: '/admin/categories',
    categoryById: (id) => `/admin/categories/${id}`,
    approveCategory: (id) => `/admin/categories/${id}/approve`,
    rejectCategory: (id) => `/admin/categories/${id}/reject`,

    banners: '/admin/banners',
    bannerById: (id) => `/admin/banners/${id}`,
    bannerImage: (id) => `/admin/banners/${id}/image`,
    bannerActive: (id) => `/admin/banners/${id}/active`,
    bannerOrder: '/admin/banners/order',

    // --- Phase J — the Super Admin console. ---
    dashboard: '/admin/dashboard',

    users: '/admin/users',
    userById: (id) => `/admin/users/${id}`,
    suspendUser: (id) => `/admin/users/${id}/suspend`,
    reactivateUser: (id) => `/admin/users/${id}/reactivate`,
    userRoles: (id) => `/admin/users/${id}/roles`,
    // One account type: which of Vendor / Affiliate a conflicting account keeps.
    userAccountType: (id) => `/admin/users/${id}/account-type`,
    revokeSessions: (id) => `/admin/users/${id}/revoke-sessions`,

    inventory: '/admin/inventory',
    inventoryByProduct: (id) => `/admin/inventory/${id}`,
    adjustInventory: (id) => `/admin/inventory/${id}/adjust`,

    orders: '/admin/orders',
    orderById: (id) => `/admin/orders/${id}`,
    collectCash: (id) => `/admin/orders/${id}/cod/collect`,
    orderInvoices: (id) => `/admin/orders/${id}/invoices`,
    orderInvoiceLink: (orderId, invoiceId) => `/admin/orders/${orderId}/invoices/${invoiceId}/link`,

    payments: '/admin/payments',
    paymentById: (id) => `/admin/payments/${id}`,
    refundPayment: (id) => `/admin/payments/${id}/refund`,

    rfqs: '/admin/b2b/rfqs',
    quotations: '/admin/b2b/quotations',

    disputes: '/admin/disputes',
    disputeById: (id) => `/admin/disputes/${id}`,
    reviewDispute: (id) => `/admin/disputes/${id}/review`,
    resolveDispute: (id) => `/admin/disputes/${id}/resolve`,

    // Retail replacement requests: ORDER_READ_ANY to read, DISPUTE_MANAGE to change.
    replacements: '/admin/replacements',
    replacementById: (id) => `/admin/replacements/${id}`,
    replacementStatus: (id) => `/admin/replacements/${id}/status`,

    // Phase 3 — business buyer verification.
    businessBuyers: '/admin/business-buyers',
    businessBuyerById: (id) => `/admin/business-buyers/${id}`,
    businessBuyerDocumentLink: (id, documentId) => `/admin/business-buyers/${id}/documents/${documentId}/link`,
    reviewBusinessBuyer: (id) => `/admin/business-buyers/${id}/review`,
    affiliates: '/admin/affiliates',
    affiliateById: (id) => `/admin/affiliates/${id}`,
    reviewAffiliate: (id) => `/admin/affiliates/${id}/review`,
    affiliateConfiguration: (id) => `/admin/affiliates/${id}/configuration`,
    affiliateCommissions: (id) => `/admin/affiliates/${id}/commissions`,

    audit: '/admin/audit',
    settings: '/admin/settings',
    // SaaS S2. The platform feature switches; one switch per PATCH.
    features: '/admin/features',
    featureByKey: (key) => `/admin/features/${encodeURIComponent(key)}`,
    // SaaS S5. Sellers' stores: list, one store, suspend, address requests.
    stores: '/admin/stores',
    storeById: (id) => `/admin/stores/${id}`,
    suspendStore: (id) => `/admin/stores/${id}/suspend`,
    unsuspendStore: (id) => `/admin/stores/${id}/unsuspend`,
    storeSlugDecision: (id) => `/admin/stores/${id}/slug-request/decision`,
    // SaaS S6d. A store's design (its draft too), drawn as shoppers see it, and taking it down.
    storeDesign: (id) => `/admin/stores/${id}/design`,
    storeDesignPreview: (id) => `/admin/stores/${id}/design/preview`,
    removeStoreDesign: (id) => `/admin/stores/${id}/design/remove`,

    // --- Phase K — settlement, payouts, reconciliation. ---
    settlements: '/admin/settlements',
    settlementOverview: '/admin/settlements/overview',
    sellerBalances: '/admin/settlements/balances',
    settlementSweep: '/admin/settlements/sweep',
    // Cashfree Easy Split settlements (all vendors) and the platform's own revenue. Read-only.
    settlementGateway: '/admin/settlements/gateway',
    settlementRevenue: '/admin/settlements/revenue',

    payouts: '/admin/payouts',
    payoutById: (id) => `/admin/payouts/${id}`,
    retryPayout: (id) => `/admin/payouts/${id}/retry`,
    cancelPayout: (id) => `/admin/payouts/${id}/cancel`,
    reviewPayoutDestination: (id) => `/admin/payouts/destinations/${id}/review`,
    affiliatePayouts: '/admin/affiliates/payouts',

    reconciliation: '/admin/reconciliation',
    reconcilePayout: (id) => `/admin/reconciliation/payouts/${id}`,

    // --- Phase L — notifications. ---
    // The admin's OWN inbox, on the same shared router.
    notifications: notificationPaths('/admin/notifications'),

    // Everybody else's: monitoring, retry and templates.
    allNotifications: '/admin/notifications-admin',
    notificationById: (id) => `/admin/notifications-admin/${id}`,
    deliveries: '/admin/notification-deliveries',
    deliveryExceptions: '/admin/notification-deliveries/exceptions',
    processDeliveries: '/admin/notification-deliveries/process',
    retryDelivery: (id) => `/admin/notification-deliveries/${id}/retry`,
    templates: '/admin/notification-templates',
    templateCatalogue: '/admin/notification-templates/catalogue',
    previewTemplate: '/admin/notification-templates/preview',
    userPreferences: (userId) => `/admin/notification-preferences/${userId}`,

    // Phase I — sponsored campaign moderation.
    adCampaigns: '/admin/ads/campaigns',
    adCampaignById: (id) => `/admin/ads/campaigns/${id}`,
    approveCampaign: (id) => `/admin/ads/campaigns/${id}/approve`,
    rejectCampaign: (id) => `/admin/ads/campaigns/${id}/reject`,
    pauseCampaign: (id) => `/admin/ads/campaigns/${id}/pause`,
    resumeCampaign: (id) => `/admin/ads/campaigns/${id}/resume`,
    endCampaign: (id) => `/admin/ads/campaigns/${id}/end`,

    // Fixed-placement sponsored SPACES — the advertising inventory.
    // A separate system from the campaign routes above; see useSpaces.js.
    sponsoredSpaces: '/admin/sponsored-spaces',
    sponsoredSpaceById: (id) => `/admin/sponsored-spaces/${id}`,
    sponsoredSpaceActive: (id) => `/admin/sponsored-spaces/${id}/active`,

    // Monthly placement auctions. The bid history here carries bidder
    // identity, which the vendor surface deliberately never does.
    adAuctions: '/admin/ad-auctions',
    adAuctionById: (id) => `/admin/ad-auctions/${id}`,
    adAuctionBids: (id) => `/admin/ad-auctions/${id}/bids`,
    closeAdAuction: (id) => `/admin/ad-auctions/${id}/close`,
    awardAdAuction: (id) => `/admin/ad-auctions/${id}/award`,
    cancelAdAuction: (id) => `/admin/ad-auctions/${id}/cancel`,
    adAuctionHousekeeping: '/admin/ad-auctions/housekeeping',

    // Placement bookings, and moderating the creative a paid winner submits.
    adContentQueue: '/admin/ad-bookings/content',
    adBookingContent: (id) => `/admin/ad-bookings/${id}/content`,
    approveAdContent: (id) => `/admin/ad-bookings/${id}/content/approve`,
    rejectAdContent: (id) => `/admin/ad-bookings/${id}/content/reject`,
  },

  // Business modules are added here as their routers land on the backend:
  // products: { list: '/products', byId: (id) => `/products/${id}` },
  // orders:   { list: '/orders' },
});

export default ENDPOINTS;
