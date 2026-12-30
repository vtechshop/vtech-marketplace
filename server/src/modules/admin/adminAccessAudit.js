import { auditAccess } from '../../middleware/auditAccess.js';
import { DATA_CATEGORIES as C, ACCESS_SCOPE as S } from '../../models/AuditLog.js';
import { PERMISSIONS as P } from '../../constants/permissions.js';

/**
 * Which administrative reads are audited, and what each one exposes
 * (Security Fix 5). One table, so the list can be reviewed in one place.
 *
 * Audited: every admin read that returns contact details, addresses, tax ids,
 * bank details, KYC or invoice documents, dispute records or notification
 * destinations — one person's (RECORD), many people's (LIST), or a private
 * file or a short-lived link to one (DOCUMENT).
 *
 * Not audited: catalogue, product, banner, ad and settings reads; queue
 * summaries that carry no personal data (the KYC queue shows business name and
 * GSTIN only); and the audit explorer itself, whose rows are already scrubbed.
 *
 * `summarise` returns ids and counts ONLY — see middleware/auditAccess.js.
 */

const data = (body) => body?.data ?? {};

export const audit = Object.freeze({
  usersList: auditAccess({
    scope: S.LIST,
    resourceType: 'User',
    permission: P.USER_READ_ANY,
    categories: [C.ACCOUNT_PROFILE, C.CONTACT_DETAILS],
  }),

  userDetail: auditAccess({
    scope: S.RECORD,
    resourceType: 'User',
    idParam: 'userId',
    permission: P.USER_READ_ANY,
    categories: [C.ACCOUNT_PROFILE, C.CONTACT_DETAILS],
    summarise: (req) => ({ subjectUser: req.validated?.params?.userId }),
  }),

  sellersList: auditAccess({
    scope: S.LIST,
    resourceType: 'SellerProfile',
    permission: P.SELLER_READ_ANY,
    categories: [C.CONTACT_DETAILS, C.TAX_IDENTITY, C.POSTAL_ADDRESS],
  }),

  /** The KYC submission: every document is handed out as a signed link. */
  sellerVerification: auditAccess({
    scope: S.DOCUMENT,
    resourceType: 'SellerVerification',
    idParam: 'verificationId',
    permission: P.SELLER_APPROVE,
    categories: [C.KYC_DOCUMENT, C.TAX_IDENTITY, C.CONTACT_DETAILS, C.POSTAL_ADDRESS],
    summarise: (_req, body) => {
      const documents = Array.isArray(data(body).documents) ? data(body).documents : [];
      return {
        subjectSeller: data(body).seller?.id,
        documentIds: documents.map((document) => document?.id),
        resultCount: documents.length,
      };
    },
  }),

  /** Billing details: invoice email and phone, address, masked PAN, signature preview link. */
  sellerBilling: auditAccess({
    scope: S.DOCUMENT,
    resourceType: 'SellerProfile',
    idParam: 'sellerId',
    permission: P.SELLER_READ_ANY,
    categories: [C.CONTACT_DETAILS, C.POSTAL_ADDRESS, C.TAX_IDENTITY, C.SIGNATURE_IMAGE],
    summarise: (req) => ({ subjectSeller: req.validated?.params?.sellerId }),
  }),

  ordersList: auditAccess({
    scope: S.LIST,
    resourceType: 'Order',
    permission: P.ORDER_READ_ANY,
    categories: [C.POSTAL_ADDRESS],
  }),

  orderDetail: auditAccess({
    scope: S.RECORD,
    resourceType: 'Order',
    idParam: 'orderId',
    permission: P.ORDER_READ_ANY,
    categories: [C.POSTAL_ADDRESS],
    summarise: (_req, body) => ({ subjectUser: data(body).order?.userId }),
  }),

  invoiceDocument: auditAccess({
    scope: S.DOCUMENT,
    resourceType: 'Invoice',
    idParam: 'invoiceId',
    permission: P.ORDER_READ_ANY,
    categories: [C.INVOICE_DOCUMENT, C.POSTAL_ADDRESS, C.TAX_IDENTITY],
    summarise: (req) => ({ documentIds: [req.validated?.params?.invoiceId], resultCount: 1 }),
  }),

  disputeDetail: auditAccess({
    scope: S.RECORD,
    resourceType: 'Dispute',
    idParam: 'disputeId',
    permission: P.DISPUTE_MANAGE,
    categories: [C.DISPUTE_RECORD],
    summarise: (_req, body) => ({ subjectUser: data(body).dispute?.buyerId, subjectSeller: data(body).dispute?.sellerId }),
  }),

  /** Retail replacement requests: the queue (no contact details, but a customer's case). */
  replacementsList: auditAccess({
    scope: S.LIST,
    resourceType: 'ReplacementRequest',
    permission: P.ORDER_READ_ANY,
    categories: [C.DISPUTE_RECORD],
  }),

  /** One request, with short-lived links to the customer's private photos. */
  replacementDetail: auditAccess({
    scope: S.DOCUMENT,
    resourceType: 'ReplacementRequest',
    idParam: 'id',
    permission: P.ORDER_READ_ANY,
    categories: [C.DISPUTE_RECORD],
    summarise: (_req, body) => ({
      subjectUser: data(body).replacement?.buyerId,
      subjectSeller: data(body).replacement?.sellerId,
      resultCount: 1,
    }),
  }),

  affiliateDetail: auditAccess({
    scope: S.RECORD,
    resourceType: 'AffiliateProfile',
    idParam: 'affiliateId',
    permission: P.AFFILIATE_READ_ANY,
    categories: [C.ACCOUNT_PROFILE, C.EARNINGS],
    summarise: (_req, body) => ({ subjectUser: data(body).affiliate?.userId }),
  }),

  /** Phase 3. The business buyer queue: masked PAN and GSTIN only. */
  businessBuyersList: auditAccess({
    scope: S.LIST,
    resourceType: 'BusinessBuyerApplication',
    permission: P.B2B_BUYER_VERIFY,
    categories: [C.TAX_IDENTITY],
  }),

  /** One application in full: PAN, GSTIN, address, the applicant, the document list. */
  businessBuyerDetail: auditAccess({
    scope: S.RECORD,
    resourceType: 'BusinessBuyerApplication',
    idParam: 'id',
    permission: P.B2B_BUYER_VERIFY,
    categories: [C.TAX_IDENTITY, C.POSTAL_ADDRESS, C.CONTACT_DETAILS, C.ACCOUNT_PROFILE],
    summarise: (_req, body) => {
      const documents = Array.isArray(data(body).documents) ? data(body).documents : [];
      return {
        subjectUser: data(body).application?.userId,
        documentIds: documents.map((document) => document?.id),
        resultCount: documents.length,
      };
    },
  }),

  /** A signed link to one buyer document (PAN card, GST certificate, ...). */
  businessBuyerDocument: auditAccess({
    scope: S.DOCUMENT,
    resourceType: 'BuyerDocument',
    idParam: 'documentId',
    permission: P.B2B_BUYER_VERIFY,
    categories: [C.KYC_DOCUMENT, C.TAX_IDENTITY],
    summarise: (req) => ({ documentIds: [req.validated?.params?.documentId], resultCount: 1 }),
  }),

  payoutsList: auditAccess({
    scope: S.LIST,
    resourceType: 'Payout',
    permission: P.PAYOUT_READ_ANY,
    categories: [C.BANK_DETAILS, C.EARNINGS],
  }),

  payoutDetail: auditAccess({
    scope: S.RECORD,
    resourceType: 'Payout',
    idParam: 'payoutId',
    permission: P.PAYOUT_READ_ANY,
    categories: [C.BANK_DETAILS, C.EARNINGS],
    summarise: (_req, body) => ({ subjectSeller: data(body).payout?.sellerId }),
  }),

  notificationDetail: auditAccess({
    scope: S.RECORD,
    resourceType: 'Notification',
    idParam: 'notificationId',
    permission: P.NOTIFICATION_READ_ANY,
    categories: [C.NOTIFICATION_CONTENT, C.NOTIFICATION_DESTINATION],
    summarise: (_req, body) => ({ subjectUser: data(body).notification?.recipientId }),
  }),

  /** Delivery rows carry each recipient's (masked) email destination. */
  notificationDeliveries: auditAccess({
    scope: S.LIST,
    resourceType: 'NotificationDelivery',
    permission: P.NOTIFICATION_READ_ANY,
    categories: [C.NOTIFICATION_DESTINATION],
  }),

  notificationPreferences: auditAccess({
    scope: S.RECORD,
    resourceType: 'NotificationPreference',
    permission: P.NOTIFICATION_READ_ANY,
    categories: [C.NOTIFICATION_SETTINGS],
    summarise: (req) => ({ subjectUser: req.validated?.params?.userId }),
  }),

  /**
   * `/api/v1/users` — the non-admin user module, under USER_READ_ANY. Reading
   * one's OWN account (`requireSelfOr`) is not an administrative read.
   */
  usersModuleList: auditAccess({
    scope: S.LIST,
    resourceType: 'User',
    permission: P.USER_READ_ANY,
    categories: [C.ACCOUNT_PROFILE, C.CONTACT_DETAILS],
  }),

  usersModuleDetail: auditAccess({
    scope: S.RECORD,
    resourceType: 'User',
    idParam: 'userId',
    permission: P.USER_READ_ANY,
    categories: [C.ACCOUNT_PROFILE, C.CONTACT_DETAILS],
    skip: (req) => String(req.validated?.params?.userId ?? req.params?.userId) === String(req.auth?.userId),
    summarise: (req) => ({ subjectUser: req.validated?.params?.userId ?? req.params?.userId }),
  }),

  /** SaaS S5. One store: its contact details, including an address the seller may keep hidden. */
  storeDetail: auditAccess({
    scope: S.RECORD,
    resourceType: 'Store',
    idParam: 'storeId',
    permission: P.STORE_READ_ANY,
    categories: [C.CONTACT_DETAILS, C.POSTAL_ADDRESS],
    summarise: (_req, body) => ({ subjectSeller: data(body).store?.seller?.id }),
  }),

  /**
   * SaaS S6d. A store's design, its draft included: its contact section and
   * the store's contact details can carry an email, a phone and an address.
   */
  storeDesign: auditAccess({
    scope: S.RECORD,
    resourceType: 'Store',
    idParam: 'storeId',
    permission: P.STORE_READ_ANY,
    categories: [C.CONTACT_DETAILS, C.POSTAL_ADDRESS],
    summarise: (_req, body) => ({ resultCount: data(body).revisions?.length }),
  }),

  storeDesignPreview: auditAccess({
    scope: S.RECORD,
    resourceType: 'Store',
    idParam: 'storeId',
    permission: P.STORE_READ_ANY,
    categories: [C.CONTACT_DETAILS, C.POSTAL_ADDRESS],
  }),
});

export default audit;
