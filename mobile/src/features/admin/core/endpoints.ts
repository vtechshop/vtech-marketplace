/**
 * The console's routes — `client/src/api/endpoints.js` `ENDPOINTS.admin`, the
 * part this area uses. Paths only; every one is under `/api/v1/admin`, which
 * the server puts behind `authenticate` and `ADMIN_PANEL_ACCESS` before the
 * route's own permission is checked.
 */
export const ADMIN_ENDPOINTS = {
  dashboard: '/admin/dashboard',

  // Phase 3 — business buyer verification.
  businessBuyers: '/admin/business-buyers',
  businessBuyerById: (id: string) => `/admin/business-buyers/${id}`,
  businessBuyerDocumentLink: (id: string, documentId: string) =>
    `/admin/business-buyers/${id}/documents/${documentId}/link`,
  reviewBusinessBuyer: (id: string) => `/admin/business-buyers/${id}/review`,

  users: '/admin/users',
  suspendUser: (id: string) => `/admin/users/${id}/suspend`,
  reactivateUser: (id: string) => `/admin/users/${id}/reactivate`,
  userRoles: (id: string) => `/admin/users/${id}/roles`,
  // One account type: which of Vendor / Affiliate a conflicting account keeps.
  userAccountType: (id: string) => `/admin/users/${id}/account-type`,

  verificationQueue: '/admin/sellers/verifications',
  /** Read-only. PAN masked; the signature only as a short-lived preview. */
  sellerBilling: (sellerId: string) => `/admin/sellers/${sellerId}/billing`,
  verificationById: (id: string) => `/admin/sellers/verifications/${id}`,
  reviewVerification: (id: string) => `/admin/sellers/verifications/${id}/review`,

  pendingProducts: '/admin/products/pending',
  productById: (id: string) => `/admin/products/${id}`,
  reviewProduct: (id: string) => `/admin/products/${id}/review`,
  // Every listing, across sellers; one taken down or put back (Task 5).
  products: '/admin/products',
  suspendProduct: (id: string) => `/admin/products/${id}/suspend`,
  reinstateProduct: (id: string) => `/admin/products/${id}/reinstate`,

  categories: '/admin/categories',

  banners: '/admin/banners',
  bannerById: (id: string) => `/admin/banners/${id}`,
  bannerImage: (id: string) => `/admin/banners/${id}/image`,
  bannerActive: (id: string) => `/admin/banners/${id}/active`,
  bannerOrder: '/admin/banners/order',
  categoryById: (id: string) => `/admin/categories/${id}`,
  approveCategory: (id: string) => `/admin/categories/${id}/approve`,
  rejectCategory: (id: string) => `/admin/categories/${id}/reject`,

  inventory: '/admin/inventory',
  adjustInventory: (productId: string) => `/admin/inventory/${productId}/adjust`,

  orders: '/admin/orders',
  collectCash: (id: string) => `/admin/orders/${id}/cod/collect`,
  orderInvoices: (id: string) => `/admin/orders/${id}/invoices`,
  orderInvoiceLink: (orderId: string, invoiceId: string) => `/admin/orders/${orderId}/invoices/${invoiceId}/link`,

  rfqs: '/admin/b2b/rfqs',
  quotations: '/admin/b2b/quotations',

  disputes: '/admin/disputes',
  disputeById: (id: string) => `/admin/disputes/${id}`,
  reviewDispute: (id: string) => `/admin/disputes/${id}/review`,
  resolveDispute: (id: string) => `/admin/disputes/${id}/resolve`,

  // Retail replacement requests: ORDER_READ_ANY to read, DISPUTE_MANAGE to change.
  replacements: '/admin/replacements',
  replacementById: (id: string) => `/admin/replacements/${id}`,
  replacementStatus: (id: string) => `/admin/replacements/${id}/status`,

  audit: '/admin/audit',
  settings: '/admin/settings',
  // SaaS S2. The platform feature switches; one switch per PATCH.
  features: '/admin/features',
  featureByKey: (key: string) => `/admin/features/${encodeURIComponent(key)}`,
  // SaaS S5. Sellers' stores: list, one store, suspend, address requests.
  stores: '/admin/stores',
  storeById: (id: string) => `/admin/stores/${id}`,
  suspendStore: (id: string) => `/admin/stores/${id}/suspend`,
  unsuspendStore: (id: string) => `/admin/stores/${id}/unsuspend`,
  storeSlugDecision: (id: string) => `/admin/stores/${id}/slug-request/decision`,
  // SaaS S6d. A store's design (its draft too), drawn as shoppers see it, and taking it down.
  storeDesign: (id: string) => `/admin/stores/${id}/design`,
  storeDesignPreview: (id: string) => `/admin/stores/${id}/design/preview`,
  removeStoreDesign: (id: string) => `/admin/stores/${id}/design/remove`,
} as const;
