/**
 * ==========================================================================
 *  ENDPOINT MAP  (Phase P3)
 * ==========================================================================
 *
 * Every path the mobile app is allowed to call, in one place — the same
 * pattern as `client/src/api/endpoints.js`, and for the same reason: a path
 * typed inline in a screen is a path nobody finds when the API moves.
 *
 * These were EXTRACTED from the router, not assumed. Phase P0 walked
 * `server/src/modules/**\/*.routes.js` and read the real method, path, guard
 * and validation schema for all 193 declared routes; only the ones below are
 * reachable by a mobile client with a customer, B2B buyer, vendor or affiliate
 * role. Admin routes are deliberately absent — the console is not a phone
 * surface, and shipping the paths would invite a screen that calls them.
 *
 * Paths are relative to `/api/v1`, which `config/env.ts` prepends.
 */

export const ENDPOINTS = {
  auth: {
    register: '/auth/register',
    /** Public: whether "Affiliate" can be chosen on Create Account right now. */
    registrationOptions: '/auth/registration-options',
    login: '/auth/login',
    refresh: '/auth/refresh',
    logout: '/auth/logout',
    logoutAll: '/auth/logout-all',
    me: '/auth/me',
    changePassword: '/auth/change-password',
    /** Public, and deliberately vague about whether the address has an account. */
    forgotPassword: '/auth/forgot-password',
    resetPassword: '/auth/reset-password',
  },

  users: {
    me: '/users/me',
  },

  /** Public storefront. `optionalAuthenticate` — no token required. */
  catalog: {
    /** The Home banners a shopper sees, in order — the website's list too. */
    banners: '/catalog/banners',
    products: '/catalog/products',
    productById: (productId: string) => `/catalog/products/${productId}`,
    related: (productId: string) => `/catalog/products/${productId}/related`,
    /** Public, like the product. Writing one is under `customer.reviews`. */
    reviews: (productId: string) => `/catalog/products/${productId}/reviews`,
    search: '/catalog/search',
    searchFacets: '/catalog/search/facets',
    facets: '/catalog/facets',
    categories: '/catalog/categories',
    categoryTree: '/catalog/categories/tree',
    /** The Categories tab: the whole tree, with counts and a picture for each — the website's too. */
    categoryBrowse: '/catalog/categories/browse',
    home: '/catalog/home',
    discover: '/catalog/discover',
  },

  /**
   * Sponsored placements.
   *
   * A SEPARATE call from the catalogue, deliberately. The server returns
   * placements in their own field and never mixes them into organic results;
   * keeping the client call separate too makes it impossible for a screen to
   * accidentally concatenate the two arrays (Phase P11).
   */
  ads: {
    sponsored: '/ads/sponsored',
    events: '/ads/events',
  },

  // SaaS S3. Which feature switches are on (`{ key: boolean }`), public, so a
  // screen whose feature is off can stay hidden. The server enforces anyway.
  platform: {
    features: '/platform/features',
  },

  // SaaS S4a. Published seller stores, as shoppers see them. Public.
  stores: {
    bySlug: (slug: string) => `/stores/${encodeURIComponent(slug)}`,
    products: (slug: string) => `/stores/${encodeURIComponent(slug)}/products`,
    // S4b. One product by its store handle (or id); the directory (own switch).
    product: (slug: string, ref: string) => `/stores/${encodeURIComponent(slug)}/products/${encodeURIComponent(ref)}`,
    directory: '/stores',
    // S6c. A collection's page (by handle, or id), and the About and Contact pages.
    collection: (slug: string, ref: string) => `/stores/${encodeURIComponent(slug)}/collections/${encodeURIComponent(ref)}`,
    page: (slug: string, page: string) => `/stores/${encodeURIComponent(slug)}/pages/${encodeURIComponent(page)}`,
  },

  /** "Ask AI": signed-in customers' support assistant — the website's too. */
  support: {
    assistant: '/support/assistant',
    assistantMessages: '/support/assistant/messages',
  },

  customer: {
    cart: {
      base: '/customer/cart',
      items: '/customer/cart/items',
      /** The cart LINE's id — `line.id` — not the product's. */
      item: (lineId: string) => `/customer/cart/items/${lineId}`,
    },
    wishlist: {
      base: '/customer/wishlist',
      item: (productId: string) => `/customer/wishlist/${productId}`,
      status: (productId: string) => `/customer/wishlist/${productId}/status`,
      moveToCart: (productId: string) => `/customer/wishlist/${productId}/move-to-cart`,
    },
    /** Writing a review, and whether this account may. Reading is `catalog.reviews`. */
    reviews: {
      eligibility: (productId: string) => `/customer/reviews/products/${productId}/eligibility`,
      create: (productId: string) => `/customer/reviews/products/${productId}`,
    },
    addresses: {
      base: '/customer/addresses',
      byId: (addressId: string) => `/customer/addresses/${addressId}`,
      makeDefault: (addressId: string) => `/customer/addresses/${addressId}/default`,
    },
    orders: {
      base: '/customer/orders',
      checkoutSummary: '/customer/orders/checkout-summary',
      byId: (orderId: string) => `/customer/orders/${orderId}`,
      cancel: (orderId: string) => `/customer/orders/${orderId}/cancel`,
      confirmDelivery: (orderId: string) => `/customer/orders/${orderId}/confirm-delivery`,
      initiatePayment: (orderId: string) => `/customer/orders/${orderId}/payment/initiate`,
      /** How THIS order may be paid, as the server sees it. */
      paymentOptions: (orderId: string) => `/customer/orders/${orderId}/payment-options`,
      /** Choose cash on delivery. No body: the method is the route. */
      cashOnDelivery: (orderId: string) => `/customer/orders/${orderId}/cod`,
      /** One invoice per seller, issued once the order has shipped. */
      invoices: (orderId: string) => `/customer/orders/${orderId}/invoices`,
      /** A five-minute link to one invoice's PDF, minted after the ownership check. */
      invoiceLink: (orderId: string, invoiceId: string) =>
        `/customer/orders/${orderId}/invoices/${invoiceId}/link`,
      /** Ask for a replacement of one delivered retail line (docs/REPLACEMENTS_API.md). */
      replacements: (orderId: string) => `/customer/orders/${orderId}/replacements`,
    },
    /**
     * A multi-seller checkout: one payment, an order per seller. Paying,
     * verifying and cancelling an open payment use `payments` with its id.
     */
    checkouts: {
      byId: (checkoutId: string) => `/customer/checkouts/${checkoutId}`,
      paymentOptions: (checkoutId: string) => `/customer/checkouts/${checkoutId}/payment-options`,
      payments: (checkoutId: string) => `/customer/checkouts/${checkoutId}/payments`,
      cashOnDelivery: (checkoutId: string) => `/customer/checkouts/${checkoutId}/cod`,
    },
    /** The 7-day retail replacement requests this customer has made. */
    replacements: {
      base: '/customer/replacements',
      byId: (id: string) => `/customer/replacements/${id}`,
      /** Multipart, field `photos`. 503 MEDIA_STORAGE_UNAVAILABLE when storage is off. */
      evidence: '/customer/replacements/evidence',
    },
    payments: {
      base: '/customer/payments',
      byId: (paymentId: string) => `/customer/payments/${paymentId}`,
      verify: (paymentId: string) => `/customer/payments/${paymentId}/verify`,
      cancel: (paymentId: string) => `/customer/payments/${paymentId}/cancel`,
    },
    notifications: {
      base: '/customer/notifications',
      byId: (id: string) => `/customer/notifications/${id}`,
      read: (id: string) => `/customer/notifications/${id}/read`,
      readAll: '/customer/notifications/read-all',
      unreadCount: '/customer/notifications/unread-count',
      preferences: '/customer/notifications/preferences',
      /**
       * Phase P. Push device registration.
       *
       * Mounted on the SHARED notification router, so one registration covers
       * every role the person holds — a vendor who is also a shopper has one
       * handset and one inbox, not three registrations that can drift apart.
       */
      devices: '/customer/notifications/devices',
      device: (deviceKey: string) => `/customer/notifications/devices/${deviceKey}`,
    },
    b2b: {
      /** Phase 3 — the caller's own business buyer application. */
      application: '/customer/b2b/application',
      applicationDocuments: '/customer/b2b/application/documents',
      applicationDocument: (id: string) => `/customer/b2b/application/documents/${id}`,
      applicationDocumentLink: (id: string) => `/customer/b2b/application/documents/${id}/link`,
      submitApplication: '/customer/b2b/application/submit',
      /** The Wholesale Home's banners — signed in, like the catalogue (the website's list too). */
      banners: '/customer/b2b/banners',
      /** The wholesale catalogue — what a wholesale banner may link. */
      products: '/customer/b2b/products',
      rfqs: '/customer/b2b/rfqs',
      rfqById: (rfqId: string) => `/customer/b2b/rfqs/${rfqId}`,
      submitRfq: (rfqId: string) => `/customer/b2b/rfqs/${rfqId}/submit`,
      withdrawRfq: (rfqId: string) => `/customer/b2b/rfqs/${rfqId}/withdraw`,
      answerClarification: (rfqId: string) =>
        `/customer/b2b/rfqs/${rfqId}/clarifications/answer`,
      quotations: '/customer/b2b/quotations',
      quotationById: (id: string) => `/customer/b2b/quotations/${id}`,
      compareQuotations: (rfqId: string) => `/customer/b2b/quotations/compare/${rfqId}`,
      acceptQuotation: (id: string) => `/customer/b2b/quotations/${id}/accept`,
      rejectQuotation: (id: string) => `/customer/b2b/quotations/${id}/reject`,
      counterQuotation: (id: string) => `/customer/b2b/quotations/${id}/counter`,
      orders: '/customer/b2b/orders',
      orderById: (orderId: string) => `/customer/b2b/orders/${orderId}`,
      cancelOrder: (orderId: string) => `/customer/b2b/orders/${orderId}/cancel`,
      confirmDelivery: (orderId: string) => `/customer/b2b/orders/${orderId}/confirm-delivery`,
      requestRefund: (orderId: string) => `/customer/b2b/orders/${orderId}/refund-request`,
      shipment: (orderId: string, shipmentId: string) =>
        `/customer/b2b/orders/${orderId}/shipments/${shipmentId}`,
      conversations: '/customer/b2b/conversations',
      conversationById: (id: string) => `/customer/b2b/conversations/${id}`,
      conversationMessages: (id: string) => `/customer/b2b/conversations/${id}/messages`,
      markConversationRead: (id: string) => `/customer/b2b/conversations/${id}/read`,
      disputes: '/customer/b2b/disputes',
      disputeById: (id: string) => `/customer/b2b/disputes/${id}`,
      disputeResponses: (id: string) => `/customer/b2b/disputes/${id}/responses`,
      withdrawDispute: (id: string) => `/customer/b2b/disputes/${id}/withdraw`,
    },
  },

  vendor: {
    me: '/vendor/me',
    // SaaS S3. The seller's own store (a DRAFT until store pages ship).
    store: {
      root: '/vendor/store',
      slugCheck: '/vendor/store/slug-check',
      slug: '/vendor/store/slug',
      media: (kind: 'logo' | 'banner') => `/vendor/store/media/${kind}`,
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
        restore: (version: number) => `/vendor/store/design/revisions/${version}/restore`,
        // S6b. Home page sections, their pictures, the owner's draft preview, collections.
        sections: '/vendor/store/design/sections',
        images: '/vendor/store/design/images',
        draftPreview: '/vendor/store/design/preview',
        collections: '/vendor/store/design/collections',
        collection: (id: string) => `/vendor/store/design/collections/${id}`,
        // S6c. The header and footer menus, and the About page.
        navigation: '/vendor/store/design/navigation',
        pages: '/vendor/store/design/pages',
      },
    },
    // Billing & Invoice Details — the signed-in seller's own; no id in the path.
    billing: '/vendor/billing',
    billingLogo: '/vendor/billing/logo',
    billingSignature: '/vendor/billing/signature',
    dashboard: '/vendor/dashboard',
    products: '/vendor/products',
    productById: (id: string) => `/vendor/products/${id}`,
    productStatus: (id: string) => `/vendor/products/${id}/status`,
    productMedia: (id: string) => `/vendor/products/${id}/media`,
    inventory: '/vendor/inventory',
    inventoryByProduct: (productId: string) => `/vendor/inventory/${productId}`,
    inventoryAdjust: (productId: string) => `/vendor/inventory/${productId}/adjust`,
    /**
     * The seller's order book.
     *
     * `?channel=B2C` is what Phase O added; without it a retail order was
     * invisible to the seller who had to ship it. The route lives under `/b2b`
     * for historical reasons and serves both channels.
     */
    orders: '/vendor/b2b/orders',
    orderById: (orderId: string) => `/vendor/b2b/orders/${orderId}`,
    /** This seller's own invoice on the order — never another seller's. */
    orderInvoice: (orderId: string) => `/vendor/b2b/orders/${orderId}/invoice`,
    orderInvoiceLink: (orderId: string) => `/vendor/b2b/orders/${orderId}/invoice/link`,
    processOrder: (orderId: string) => `/vendor/b2b/orders/${orderId}/process`,
    readyToShip: (orderId: string) => `/vendor/b2b/orders/${orderId}/ready-to-ship`,
    shipments: (orderId: string) => `/vendor/b2b/orders/${orderId}/shipments`,
    shipShipment: (orderId: string, shipmentId: string) =>
      `/vendor/b2b/orders/${orderId}/shipments/${shipmentId}/ship`,
    rfqs: '/vendor/b2b/rfqs',
    rfqById: (rfqId: string) => `/vendor/b2b/rfqs/${rfqId}`,
    quotations: '/vendor/b2b/quotations',
    settlements: '/vendor/settlements',
    /** Under `/settlements`. There is no `/vendor/balance`. */
    balance: '/vendor/settlements/balance',
    payouts: '/vendor/payouts',
    campaigns: '/vendor/ads/campaigns',
    campaignById: (id: string) => `/vendor/ads/campaigns/${id}`,
    /** Retail replacement requests on this seller's own lines (`return:manage`). */
    replacements: '/vendor/replacements',
    replacementById: (id: string) => `/vendor/replacements/${id}`,
    replacementStatus: (id: string) => `/vendor/replacements/${id}/status`,
    notifications: {
      base: '/vendor/notifications',
      unreadCount: '/vendor/notifications/unread-count',
      read: (id: string) => `/vendor/notifications/${id}/read`,
      preferences: '/vendor/notifications/preferences',
    },
  },

  affiliate: {
    me: '/affiliate/me',
    attribute: '/affiliate/attribute',
    referrals: '/affiliate/referrals',
    commissions: '/affiliate/commissions',
    payouts: '/affiliate/payouts',
    notifications: {
      base: '/affiliate/notifications',
      unreadCount: '/affiliate/notifications/unread-count',
      read: (id: string) => `/affiliate/notifications/${id}/read`,
      preferences: '/affiliate/notifications/preferences',
    },
  },
} as const;

export default ENDPOINTS;
