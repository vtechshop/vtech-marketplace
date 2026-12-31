/* eslint-disable react-refresh/only-export-components, react/only-export-components --
   This file is a route manifest: it exports the router object alongside lazy
   component references. That is the intended shape, not a fast-refresh bug. */
import { lazy, Suspense } from 'react';
import { createBrowserRouter, Navigate } from 'react-router-dom';
import AppShell from '@/components/layout/AppShell';
import PageLoader from '@/components/feedback/PageLoader';
import { ProtectedRoute } from '@/routes/ProtectedRoute';
import { SellerRoute } from '@/routes/SellerRoute';
import { WorkspaceGuard } from '@/routes/WorkspaceGuard';
import { GuestRoute } from '@/routes/GuestRoute';
import { RoleRoute } from '@/routes/RoleRoute';
import { B2BHistoryRoute } from '@/routes/B2BHistoryRoute';
import { PERMISSIONS } from '@/constants/roles';
import Home from '@/pages/Home';

/**
 * The route tree. One file, so the whole navigable surface is readable at a
 * glance.
 *
 * Conventions for the modules to come:
 *   - Public routes go directly under the AppShell layout route.
 *   - Signed-in routes nest under <ProtectedRoute />.
 *   - Role- or permission-scoped routes nest under <RoleRoute permissions={[…]} />,
 *     naming the same permission the backend endpoint requires.
 *   - Everything except the landing page is lazy loaded, so a vendor never
 *     downloads the admin bundle.
 */

const Login = lazy(() => import('@/pages/Login'));
const Register = lazy(() => import('@/pages/Register'));
const ForgotPassword = lazy(() => import('@/pages/ForgotPassword'));
const ResetPassword = lazy(() => import('@/pages/ResetPassword'));
const Dashboard = lazy(() => import('@/pages/Dashboard'));
const Forbidden = lazy(() => import('@/pages/Forbidden'));
const NotFound = lazy(() => import('@/pages/NotFound'));
const Terms = lazy(() => import('@/pages/Terms'));
const Privacy = lazy(() => import('@/pages/Privacy'));
const RefundPolicy = lazy(() => import('@/pages/RefundPolicy'));
const ReturnReplacementPolicy = lazy(() => import('@/pages/ReturnReplacementPolicy'));
const CancellationPolicy = lazy(() => import('@/pages/CancellationPolicy'));
const Contact = lazy(() => import('@/pages/Contact'));
const ShippingPolicy = lazy(() => import('@/pages/ShippingPolicy'));
const SellerTerms = lazy(() => import('@/pages/SellerTerms'));
const About = lazy(() => import('@/pages/About'));
const AccountDeletion = lazy(() => import('@/pages/AccountDeletion'));

// --- DEMAND side, Person 1 ---
const ProductList = lazy(() => import('@/pages/ProductList'));
const Categories = lazy(() => import('@/pages/Categories'));
const StorePage = lazy(() => import('@/pages/StorePage'));
const StoreProductPage = lazy(() => import('@/pages/StoreProductPage'));
// SaaS S6c. A store's every product, its collections, and its About and Contact pages.
const StoreCatalogPage = lazy(() => import('@/pages/StorePage').then((module) => ({ default: module.StoreCatalogPage })));
const StoreCollectionPage = lazy(() => import('@/pages/StoreCollectionPage'));
const StoreInfoPage = lazy(() => import('@/pages/StoreInfoPage'));
const StoresDirectory = lazy(() => import('@/pages/StoresDirectory'));
const ProductDetail = lazy(() => import('@/pages/ProductDetail'));
const Cart = lazy(() => import('@/pages/Cart'));
const Checkout = lazy(() => import('@/pages/Checkout'));
const Orders = lazy(() => import('@/pages/Orders'));
const OrderDetail = lazy(() => import('@/pages/OrderDetail'));
const Payment = lazy(() => import('@/pages/Payment'));
const CheckoutDetail = lazy(() => import('@/pages/CheckoutDetail'));
const Procurement = lazy(() => import('@/pages/b2b/Procurement'));
const WholesaleCatalogue = lazy(() => import('@/pages/b2b/WholesaleCatalogue'));
const WholesaleProductDetail = lazy(() => import('@/pages/b2b/WholesaleProductDetail'));
const CreateRfq = lazy(() => import('@/pages/b2b/CreateRfq'));
const RfqDetail = lazy(() => import('@/pages/b2b/RfqDetail'));
const SupplierConversation = lazy(() => import('@/pages/b2b/SupplierConversation'));
const CompareQuotations = lazy(() => import('@/pages/b2b/CompareQuotations'));
const QuotationDetail = lazy(() => import('@/pages/b2b/QuotationDetail'));
const B2BOrders = lazy(() => import('@/pages/b2b/B2BOrders'));
const B2BOrderDetail = lazy(() => import('@/pages/b2b/B2BOrderDetail'));
const BuyerDisputeList = lazy(() =>
  import('@/pages/b2b/Disputes').then((m) => ({ default: m.BuyerDisputeList })),
);
const BuyerDisputeDetail = lazy(() =>
  import('@/pages/b2b/Disputes').then((m) => ({ default: m.BuyerDisputeDetail })),
);
const AffiliateDashboard = lazy(() => import('@/pages/affiliate/AffiliateDashboard'));
const AffiliateCommissions = lazy(() => import('@/pages/affiliate/AffiliateCommissions'));
const AffiliateCommissionDetail = lazy(() =>
  import('@/pages/affiliate/AffiliateCommissions').then((m) => ({
    default: m.AffiliateCommissionDetail,
  })),
);
const Wishlist = lazy(() => import('@/pages/Wishlist'));
const Profile = lazy(() => import('@/pages/account/Profile'));
const Addresses = lazy(() => import('@/pages/account/Addresses'));
const Security = lazy(() => import('@/pages/account/Security'));
const BusinessBuyer = lazy(() => import('@/pages/account/BusinessBuyer'));
// Retail 7-day replacement requests (docs/REPLACEMENTS_API.md), three audiences.
const CustomerReplacements = lazy(() => import('@/pages/account/Replacements'));
const CustomerReplacementDetail = lazy(() =>
  import('@/pages/account/Replacements').then((m) => ({ default: m.CustomerReplacementDetail })),
);
const VendorReplacements = lazy(() => import('@/pages/vendor/VendorReplacements'));
const VendorReplacementDetail = lazy(() =>
  import('@/pages/vendor/VendorReplacements').then((m) => ({ default: m.VendorReplacementDetail })),
);
const AdminReplacements = lazy(() => import('@/pages/admin/AdminReplacements'));
const AdminReplacementDetail = lazy(() =>
  import('@/pages/admin/AdminReplacements').then((m) => ({ default: m.AdminReplacementDetail })),
);

// --- SUPPLY and PLATFORM side, Person 2 ---
const VendorOnboarding = lazy(() => import('@/pages/vendor/VendorOnboarding'));
const VendorDashboard = lazy(() => import('@/pages/vendor/VendorDashboard'));
const VendorPlatformFee = lazy(() => import('@/pages/vendor/VendorPlatformFee'));
const VendorBilling = lazy(() => import('@/pages/vendor/VendorBilling'));
const VendorStoreSettings = lazy(() => import('@/pages/vendor/VendorStoreSettings'));
const VendorStoreDesign = lazy(() => import('@/pages/vendor/VendorStoreDesign'));
// SaaS S6b. Home page sections, collections, and the owner's draft preview.
const VendorStoreSections = lazy(() => import('@/pages/vendor/VendorStoreSections'));
const VendorStoreCollections = lazy(() => import('@/pages/vendor/VendorStoreCollections'));
const VendorStorePreview = lazy(() => import('@/pages/vendor/VendorStorePreview'));
// SaaS S6c. The store's header and footer menus, and its About page.
const VendorStoreNavigation = lazy(() => import('@/pages/vendor/VendorStoreNavigation'));
const VendorStorePages = lazy(() => import('@/pages/vendor/VendorStorePages'));
const VendorProducts = lazy(() => import('@/pages/vendor/VendorProducts'));
const VendorProductEditor = lazy(() => import('@/pages/vendor/VendorProductEditor'));
const VendorInventory = lazy(() => import('@/pages/vendor/VendorInventory'));
const Notifications = lazy(() => import('@/pages/account/Notifications'));
const AdminNotificationDeliveries = lazy(() => import('@/pages/admin/AdminNotifications'));
const AdminNotificationTemplates = lazy(() =>
  import('@/pages/admin/AdminNotifications').then((m) => ({
    default: m.AdminNotificationTemplates,
  })),
);
const VendorSettlements = lazy(() => import('@/pages/vendor/VendorSettlements'));
const AffiliatePayouts = lazy(() => import('@/pages/affiliate/AffiliatePayouts'));
const AdminSettlementOverview = lazy(() => import('@/pages/admin/AdminSettlements'));
const AdminPayouts = lazy(() =>
  import('@/pages/admin/AdminSettlements').then((m) => ({ default: m.AdminPayouts })),
);
const AdminReconciliation = lazy(() =>
  import('@/pages/admin/AdminSettlements').then((m) => ({ default: m.AdminReconciliation })),
);
const VendorRfqs = lazy(() => import('@/pages/vendor/VendorRfqs'));
const VendorRfqDetail = lazy(() => import('@/pages/vendor/VendorRfqDetail'));
const VendorB2BOrders = lazy(() => import('@/pages/vendor/VendorB2BOrders'));
const VendorB2BOrderDetail = lazy(() => import('@/pages/vendor/VendorB2BOrderDetail'));
const VendorCampaigns = lazy(() => import('@/pages/vendor/VendorCampaigns'));
const VendorCampaignDetail = lazy(() => import('@/pages/vendor/VendorCampaignDetail'));
const VendorAdBookings = lazy(() => import('@/pages/vendor/VendorAdBookings'));
const VendorAdAuctions = lazy(() => import('@/pages/vendor/VendorAdAuctions'));
const VendorAdAuctionDetail = lazy(() => import('@/pages/vendor/VendorAdAuctionDetail'));
const VendorDisputeList = lazy(() =>
  import('@/pages/b2b/Disputes').then((m) => ({ default: m.VendorDisputeList })),
);
const VendorDisputeDetail = lazy(() =>
  import('@/pages/b2b/Disputes').then((m) => ({ default: m.VendorDisputeDetail })),
);
const AdminDashboard = lazy(() => import('@/pages/admin/AdminDashboard'));
const AdminUsers = lazy(() => import('@/pages/admin/AdminUsers'));
const AdminAffiliateReview = lazy(() => import('@/pages/admin/AdminAffiliateReview'));
const AdminBusinessBuyers = lazy(() => import('@/pages/admin/AdminBusinessBuyers'));
const AdminDisputes = lazy(() => import('@/pages/admin/AdminDisputes'));
const AdminSettings = lazy(() => import('@/pages/admin/AdminSettings'));
const AdminPlatformFee = lazy(() => import('@/pages/admin/AdminPlatformFee'));
const AdminFeatureControls = lazy(() => import('@/pages/admin/AdminFeatureControls'));
const AdminStores = lazy(() => import('@/pages/admin/AdminStores'));
const AdminStoreDetail = lazy(() => import('@/pages/admin/AdminStoreDetail'));
const AdminStoreDesignPreview = lazy(() => import('@/pages/admin/AdminStoreDesignPreview'));
const AdminOrders = lazy(() =>
  import('@/pages/admin/AdminOperations').then((m) => ({ default: m.AdminOrders })),
);
const AdminInventory = lazy(() =>
  import('@/pages/admin/AdminOperations').then((m) => ({ default: m.AdminInventory })),
);
const AdminB2B = lazy(() =>
  import('@/pages/admin/AdminOperations').then((m) => ({ default: m.AdminB2B })),
);
const AdminAudit = lazy(() =>
  import('@/pages/admin/AdminOperations').then((m) => ({ default: m.AdminAudit })),
);
const AdminSellerReview = lazy(() => import('@/pages/admin/AdminSellerReview'));
const AdminProductReview = lazy(() => import('@/pages/admin/AdminProductReview'));
const AdminListings = lazy(() => import('@/pages/admin/AdminListings'));
const AdminCampaignReview = lazy(() => import('@/pages/admin/AdminCampaignReview'));
const AdminCategories = lazy(() => import('@/pages/admin/AdminCategories'));
const AdminBanners = lazy(() => import('@/pages/admin/AdminBanners'));
const AdminPayments = lazy(() => import('@/pages/admin/AdminPayments'));
const AdminSponsoredSpaces = lazy(() => import('@/pages/admin/AdminSponsoredSpaces'));
const AdminSpaceAuctions = lazy(() => import('@/pages/admin/AdminSpaceAuctions'));
const AdminSpaceContentReview = lazy(() => import('@/pages/admin/AdminSpaceContentReview'));

/** Wraps a lazy element in its own Suspense boundary. */
const withSuspense = (Element) => (
  <Suspense fallback={<PageLoader />}>
    <Element />
  </Suspense>
);

export const router = createBrowserRouter([
  {
    element: <AppShell />,
    children: [
      // --- Public --------------------------------------------------------
      { index: true, element: <Home /> },
      { path: 'products', element: withSuspense(ProductList) },
      { path: 'products/:productId', element: withSuspense(ProductDetail) },
      { path: 'categories', element: withSuspense(Categories) },
      // SaaS S4a. A seller's published store. Public; the API decides what is shown.
      { path: 'store/:slug', element: withSuspense(StorePage) },
      // S4b. A store's product by its handle, and the store directory (own switch).
      { path: 'store/:slug/products', element: withSuspense(StoreCatalogPage) },
      { path: 'store/:slug/products/:ref', element: withSuspense(StoreProductPage) },
      { path: 'store/:slug/collections/:ref', element: withSuspense(StoreCollectionPage) },
      { path: 'store/:slug/pages/:page', element: withSuspense(StoreInfoPage) },
      { path: 'stores', element: withSuspense(StoresDirectory) },
      { path: 'forbidden', element: withSuspense(Forbidden) },
      // Legal pages are read before an account exists, so they are never behind one.
      { path: 'terms', element: withSuspense(Terms) },
      { path: 'privacy', element: withSuspense(Privacy) },
      { path: 'refund-policy', element: withSuspense(RefundPolicy) },
      { path: 'return-replacement-policy', element: withSuspense(ReturnReplacementPolicy) },
      { path: 'cancellation-policy', element: withSuspense(CancellationPolicy) },
      { path: 'contact', element: withSuspense(Contact) },
      { path: 'shipping-policy', element: withSuspense(ShippingPolicy) },
      { path: 'seller-terms', element: withSuspense(SellerTerms) },
      { path: 'about', element: withSuspense(About) },
      // Public on purpose: app stores link here, and it must open for somebody
      // who can no longer sign in.
      { path: 'account-deletion', element: withSuspense(AccountDeletion) },

      // --- Signed-out only -----------------------------------------------
      {
        element: <GuestRoute />,
        children: [
          { path: 'login', element: withSuspense(Login) },
          { path: 'register', element: withSuspense(Register) },
          /**
           * Password recovery sits behind GuestRoute with the other two: a
           * signed-in person who wants a new password has `/change-password`,
           * which asks for the current one. Someone who reaches these pages
           * with a live session is a signed-in browser following a link from
           * an inbox, and sending them to the authenticated flow is both more
           * useful and one fewer way to spend a reset token by accident.
           */
          { path: 'forgot-password', element: withSuspense(ForgotPassword) },
          { path: 'reset-password', element: withSuspense(ResetPassword) },
        ],
      },

      // --- Requires a session ---------------------------------------------
      {
        // WorkspaceGuard: /vendor/* and /affiliate/* show the account-type
        // refusal in place of the page when this account is the other type.
        element: (
          <ProtectedRoute>
            <WorkspaceGuard />
          </ProtectedRoute>
        ),
        children: [
          { path: 'dashboard', element: withSuspense(Dashboard) },
          { path: 'cart', element: withSuspense(Cart) },
          /**
           * Checkout, order history and payment all read the customer orders
           * router, which requires ORDER_READ_OWN — held by CUSTOMER and
           * B2B_BUYER, not by VENDOR or AFFILIATE on their own. An account that
           * cannot buy is sent to /forbidden here, instead of being shown
           * "Could not load your orders" by a 403 it was always going to get.
           * The server still decides; this only stops offering the page.
           */
          {
            element: <RoleRoute permissions={[PERMISSIONS.ORDER_READ_OWN]} />,
            children: [
              { path: 'checkout', element: withSuspense(Checkout) },
              { path: 'orders', element: withSuspense(Orders) },
              { path: 'orders/:orderId', element: withSuspense(OrderDetail) },
              { path: 'orders/:orderId/pay', element: withSuspense(Payment) },
              // A multi-seller checkout: its orders, and the one payment for them.
              { path: 'checkouts/:checkoutId', element: withSuspense(CheckoutDetail) },
              { path: 'checkouts/:checkoutId/pay', element: withSuspense(Payment) },
              // The customer's replacement requests: the same ORDER_READ_OWN the
              // /customer/replacements API requires. Made from the order's page.
              { path: 'account/replacements', element: withSuspense(CustomerReplacements) },
              {
                path: 'account/replacements/:replacementId',
                element: withSuspense(CustomerReplacementDetail),
              },
            ],
          },
          { path: 'wishlist', element: withSuspense(Wishlist) },

          /**
           * Phase H. The affiliate home is open to any signed-in user, because
           * it is ALSO the page you join the programme from — gating it behind
           * an affiliate permission would make the programme unreachable. The
           * money pages below are guarded properly.
           */
          { path: 'affiliate', element: withSuspense(AffiliateDashboard) },
          { path: 'account', element: <Navigate to="/account/profile" replace /> },
          { path: 'account/profile', element: withSuspense(Profile) },
          { path: 'account/addresses', element: withSuspense(Addresses) },
          // Changing your own password needs a session and nothing else; the
          // endpoint asks for the current password itself.
          { path: 'account/security', element: withSuspense(Security) },
          // Phase 3. Any signed-in account may apply to buy wholesale — this is
          // the page you visit BEFORE you have the permission.
          { path: 'account/business-buyer', element: withSuspense(BusinessBuyer) },
          /**
           * Phase L. ONE page for every audience — it switches between the
           * inboxes this account actually has. No permission gate: reading your
           * own notifications is part of having an account, and gating it would
           * mean an unusual role combination silently losing its inbox.
           */
          { path: 'account/notifications', element: withSuspense(Notifications) },

          // Any signed-in user may apply to sell, so /vendor is not gated by
          // the VENDOR role - that is exactly the page you visit before you
          // have it. The dashboard behind it requires the capability.
          { path: 'vendor', element: withSuspense(VendorOnboarding) },
          {
            element: <RoleRoute permissions={[PERMISSIONS.SELLER_PROFILE_MANAGE]} />,
            children: [
              // Billing & invoice details: in every seller status, like the business
              // details on /vendor — so outside SellerRoute, which wants APPROVED.
              { path: 'vendor/billing', element: withSuspense(VendorBilling) },
              {
                // Permission says the token MAY; SellerRoute says the account IS.
                element: <SellerRoute />,
                children: [
                  { path: 'vendor/dashboard', element: withSuspense(VendorDashboard) },
                  // The annual platform fee. Open to a seller whose fee lapsed:
                  // this is where they pay it.
                  { path: 'vendor/platform-fee', element: withSuspense(VendorPlatformFee) },
                  { path: 'vendor/products', element: withSuspense(VendorProducts) },
                  { path: 'vendor/products/new', element: withSuspense(VendorProductEditor) },
                  {
                    path: 'vendor/products/:productId',
                    element: withSuspense(VendorProductEditor),
                  },
                ],
              },
            ],
          },

          // SaaS S3. The seller's own store (a DRAFT). APPROVED sellers only,
          // as on the server; the page itself says so when the platform's
          // `stores` switch is off.
          {
            element: <RoleRoute permissions={[PERMISSIONS.STORE_MANAGE]} />,
            children: [
              {
                element: <SellerRoute />,
                children: [
                  { path: 'vendor/store', element: withSuspense(VendorStoreSettings) },
                  // S6a. The store page's design (also needs the `storeBuilder` switch).
                  { path: 'vendor/store/design', element: withSuspense(VendorStoreDesign) },
                  { path: 'vendor/store/sections', element: withSuspense(VendorStoreSections) },
                  { path: 'vendor/store/collections', element: withSuspense(VendorStoreCollections) },
                  { path: 'vendor/store/preview', element: withSuspense(VendorStorePreview) },
                  { path: 'vendor/store/navigation', element: withSuspense(VendorStoreNavigation) },
                  { path: 'vendor/store/pages', element: withSuspense(VendorStorePages) },
                ],
              },
            ],
          },

          // Inventory is gated on the permission the SERVER actually checks,
          // not on the seller-profile group it sits beside. Both are on the
          // vendor bundle today, but the client gate should say what the API
          // will enforce, or the two drift apart silently.
          /**
           * Phase F — B2B procurement, buyer side.
           *
           * TWO GATES, because browsing and transacting are two rights.
           *
           * The wing used to sit behind one `B2B_QUOTE_REQUEST` gate, which
           * meant a retail customer, a seller or an affiliate clicking "B2B"
           * in the mode switch landed on /forbidden. The switch offers the
           * wholesale area to every signed-in account, so the area has to open
           * for them — and the marketplace has every reason to let someone see
           * what they would be signing up for.
           *
           * Each gate names the permission the matching API enforces, so the
           * UI and the server cannot drift: the catalogue answers to
           * `b2b:catalog:read` and everything below it to `b2b:quote:request`.
           * The server remains the authority either way.
           */
          {
            element: <RoleRoute permissions={[PERMISSIONS.B2B_CATALOG_READ]} />,
            children: [
              // The wholesale landing page and catalogue — the shop window.
              // Every authenticated account holds B2B_CATALOG_READ, so this is
              // effectively "any signed-in visitor", including roles that do
              // not exist yet.
              { path: 'b2b', element: withSuspense(Procurement) },
              { path: 'b2b/products', element: withSuspense(WholesaleCatalogue) },
              { path: 'b2b/products/:productId', element: withSuspense(WholesaleProductDetail) },
            ],
          },
          /**
           * Doing business, not looking at it. Unchanged: B2B_QUOTE_REQUEST
           * belongs to B2B_BUYER and ADMIN, and every endpoint behind these
           * screens still demands it.
           */
          {
            /**
             * Gated on CHAT_READ, which is what the conversation endpoints
             * themselves require — not on B2B_QUOTE_REQUEST like the block
             * below. A buyer may message a supplier about a listing without
             * ever raising a quote request, so borrowing the RFQ gate here
             * would lock out accounts the server would have served.
             */
            // Phase 3: CHAT_READ as before, or wholesale history (B2B_HISTORY_READ_OWN
            // with a business buyer application on file) — so a buyer under
            // review keeps their past threads. Same rule as the server.
            element: <B2BHistoryRoute alsoAllow={[PERMISSIONS.CHAT_READ]} />,
            children: [
              {
                path: 'b2b/messages/:conversationId',
                element: withSuspense(SupplierConversation),
              },
            ],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.B2B_QUOTE_REQUEST]} />,
            children: [{ path: 'b2b/rfqs/new', element: withSuspense(CreateRfq) }],
          },
          /**
           * Phase 3. Your own wholesale history — B2BHistoryRoute: quote
           * permission, or B2B_HISTORY_READ_OWN with an application on file,
           * which is what these endpoints now require. A buyer whose access is
           * under review or withdrawn keeps reading (and acting on) what they
           * already have; starting anything new is refused by the server.
           */
          {
            element: <B2BHistoryRoute />,
            children: [
              { path: 'b2b/rfqs/:rfqId', element: withSuspense(RfqDetail) },
              { path: 'b2b/rfqs/:rfqId/compare', element: withSuspense(CompareQuotations) },
              { path: 'b2b/quotations/:quotationId', element: withSuspense(QuotationDetail) },
              // Phase G — wholesale order tracking and disputes.
              { path: 'b2b/orders', element: withSuspense(B2BOrders) },
              { path: 'b2b/orders/:orderId', element: withSuspense(B2BOrderDetail) },
              { path: 'b2b/disputes', element: withSuspense(BuyerDisputeList) },
              { path: 'b2b/disputes/:disputeId', element: withSuspense(BuyerDisputeDetail) },
            ],
          },

          {
            element: <RoleRoute permissions={[PERMISSIONS.INVENTORY_READ]} />,
            children: [
              {
                // Permission says the token MAY; SellerRoute says the account IS.
                element: <SellerRoute />,
                children: [{ path: 'vendor/inventory', element: withSuspense(VendorInventory) }],
              },
            ],
          },

          /**
           * Retail replacement requests, seller side. RETURN_MANAGE is what the
           * /vendor/replacements API checks (behind an approved seller), and a
           * notification links straight to /vendor/replacements/<id>.
           */
          {
            element: <RoleRoute permissions={[PERMISSIONS.RETURN_MANAGE]} />,
            children: [
              {
                // Permission says the token MAY; SellerRoute says the account IS.
                element: <SellerRoute />,
                children: [
                  { path: 'vendor/replacements', element: withSuspense(VendorReplacements) },
                  {
                    path: 'vendor/replacements/:replacementId',
                    element: withSuspense(VendorReplacementDetail),
                  },
                ],
              },
            ],
          },

          /**
           * Phase K. A seller's own earnings and payouts.
           *
           * SETTLEMENT_READ_OWN, which is what the API checks on the balance
           * and statement routes. Requesting a payout needs PAYOUT_REQUEST_OWN
           * as well, and the page hides that button rather than gating the
           * whole screen — a seller who may read their balance but not move it
           * should still see it.
           */
          {
            element: <RoleRoute permissions={[PERMISSIONS.SETTLEMENT_READ_OWN]} />,
            children: [
              {
                // Permission says the token MAY; SellerRoute says the account IS.
                element: <SellerRoute />,
                children: [
                  { path: 'vendor/settlements', element: withSuspense(VendorSettlements) },
                  {
                    path: 'vendor/payouts',
                    element: <Navigate to="/vendor/settlements" replace />,
                  },
                ],
              },
            ],
          },

          // Phase K. Affiliate commission payouts — a different balance, a
          // different collection, the same permission shape.
          {
            element: <RoleRoute permissions={[PERMISSIONS.PAYOUT_READ_OWN]} />,
            children: [{ path: 'affiliate/payouts', element: withSuspense(AffiliatePayouts) }],
          },

          // Phase F — B2B procurement, supplier side.
          // Phase I — sponsored ads, seller side. Gated on the permission the
          // server actually checks, so the client gate says what the API enforces.
          {
            element: <RoleRoute permissions={[PERMISSIONS.SPONSORSHIP_MANAGE]} />,
            children: [
              {
                // Permission says the token MAY; SellerRoute says the account IS.
                // An administrator holds this permission and sells nothing, and
                // was shown these pages only for every request on them to be refused.
                element: <SellerRoute />,
                children: [
                  { path: 'vendor/ads', element: withSuspense(VendorCampaigns) },
                  { path: 'vendor/ads/:campaignId', element: withSuspense(VendorCampaignDetail) },
                  // Monthly sponsored-space auctions, beside the campaigns: bidding
                  // and what this vendor won. Same gate, because the same API
                  // permission guards both.
                  { path: 'vendor/ad-auctions', element: withSuspense(VendorAdAuctions) },
                  { path: 'vendor/ad-auctions/:auctionId', element: withSuspense(VendorAdAuctionDetail) },
                  { path: 'vendor/ad-bookings', element: withSuspense(VendorAdBookings) },
                ],
              },
            ],
          },

          {
            /**
             * The supplier's own message thread, opened from the header inbox.
             *
             * Gated on CHAT_READ — what the conversation endpoints require —
             * not on B2B_RFQ_READ like the block below: a buyer may message a
             * supplier about a listing with no RFQ anywhere in sight, and that
             * thread has to be readable.
             *
             * It is NOT in any nav or sidebar, by request. The only way here is
             * a row in the inbox.
             */
            element: <RoleRoute permissions={[PERMISSIONS.CHAT_READ]} />,
            children: [
              {
                // Permission says the token MAY; SellerRoute says the account IS.
                element: <SellerRoute />,
                children: [
                  {
                    path: 'vendor/messages/:conversationId',
                    element: withSuspense(SupplierConversation),
                  },
                ],
              },
            ],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.B2B_RFQ_READ]} />,
            children: [
              {
                // Permission says the token MAY; SellerRoute says the account IS.
                element: <SellerRoute />,
                children: [
                  { path: 'vendor/b2b/rfqs', element: withSuspense(VendorRfqs) },
                  { path: 'vendor/b2b/rfqs/:rfqId', element: withSuspense(VendorRfqDetail) },
                  // Phase G — fulfilment and disputes.
                  { path: 'vendor/b2b/orders', element: withSuspense(VendorB2BOrders) },
                  { path: 'vendor/b2b/orders/:orderId', element: withSuspense(VendorB2BOrderDetail) },
                  { path: 'vendor/b2b/disputes', element: withSuspense(VendorDisputeList) },
                  { path: 'vendor/b2b/disputes/:disputeId', element: withSuspense(VendorDisputeDetail) },
                ],
              },
            ],
          },
          // Commission figures are money, and are guarded on the permission
          // the SERVER checks rather than on the affiliate role.
          {
            element: <RoleRoute permissions={[PERMISSIONS.COMMISSION_READ_OWN]} />,
            children: [
              { path: 'affiliate/commissions', element: withSuspense(AffiliateCommissions) },
              {
                path: 'affiliate/commissions/:commissionId',
                element: withSuspense(AffiliateCommissionDetail),
              },
            ],
          },

          /**
           * Phase J — the platform console.
           *
           * The group gate is ADMIN_PANEL_ACCESS, which is what the server puts
           * in front of the whole /admin router. Individual screens then nest
           * under the SPECIFIC permission their endpoints require, so the
           * client's gates say exactly what the API will enforce rather than
           * treating "admin" as one undifferentiated capability.
           *
           * These are courtesies, not security. Every one of these screens
           * calls an endpoint that re-authorises the request regardless of what
           * the browser rendered.
           */
          {
            element: <RoleRoute permissions={[PERMISSIONS.ADMIN_PANEL_ACCESS]} />,
            children: [
              { path: 'admin', element: <Navigate to="/admin/dashboard" replace /> },
              { path: 'admin/dashboard', element: withSuspense(AdminDashboard) },
            ],
          },

          /**
           * The three review queues, each behind the permission its OWN first
           * request needs — not behind "admin" in general.
           *
           * `GET /admin/sellers/verifications` requires SELLER_APPROVE,
           * `GET /admin/products/pending` requires PRODUCT_APPROVE and
           * `GET /admin/ads/campaigns` requires SPONSORSHIP_MODERATE. Gated on
           * ADMIN_PANEL_ACCESS alone, a console account holding that and
           * nothing else would have rendered all three and then been refused by
           * the server on load. Every other admin route here already names its
           * own permission, and `AdminNav` already hides these three links on
           * exactly these permissions — the router was the one place that
           * disagreed with both the navigation and the API.
           */
          {
            element: <RoleRoute permissions={[PERMISSIONS.SELLER_APPROVE]} />,
            children: [{ path: 'admin/sellers', element: withSuspense(AdminSellerReview) }],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.PRODUCT_APPROVE]} />,
            children: [{ path: 'admin/products', element: withSuspense(AdminProductReview) }],
          },
          {
            // Every listing across sellers: GET /admin/products needs PRODUCT_READ_ANY.
            // Suspending and reinstating need PRODUCT_SUSPEND, checked on the page and the server.
            element: <RoleRoute permissions={[PERMISSIONS.PRODUCT_READ_ANY]} />,
            children: [{ path: 'admin/listings', element: withSuspense(AdminListings) }],
          },
          {
            // CATEGORY_MANAGE is what every /admin/categories endpoint checks.
            element: <RoleRoute permissions={[PERMISSIONS.CATEGORY_MANAGE]} />,
            children: [{ path: 'admin/categories', element: withSuspense(AdminCategories) }],
          },
          {
            // CONTENT_MANAGE is what every /admin/banners endpoint checks.
            element: <RoleRoute permissions={[PERMISSIONS.CONTENT_MANAGE]} />,
            children: [{ path: 'admin/banners', element: withSuspense(AdminBanners) }],
          },
          {
            // PAYMENT_READ_ANY opens the list. Refunding needs PAYMENT_REFUND as
            // well, which the page checks before offering it and the server
            // checks before doing it.
            element: <RoleRoute permissions={[PERMISSIONS.PAYMENT_READ_ANY]} />,
            children: [{ path: 'admin/payments', element: withSuspense(AdminPayments) }],
          },
          {
            // Phase I. SPONSORSHIP_MODERATE appears only in the ADMIN row — the
            // comment here used to claim this gate existed; now it does.
            element: <RoleRoute permissions={[PERMISSIONS.SPONSORSHIP_MODERATE]} />,
            children: [
              { path: 'admin/ads', element: withSuspense(AdminCampaignReview) },
              // The fixed-placement monthly auction system, beside campaign
              // moderation and on the same permission: the inventory an
              // administrator defines, the bidding, and the creative review.
              { path: 'admin/sponsored-spaces', element: withSuspense(AdminSponsoredSpaces) },
              { path: 'admin/ad-auctions', element: withSuspense(AdminSpaceAuctions) },
              { path: 'admin/ad-content', element: withSuspense(AdminSpaceContentReview) },
            ],
          },

          {
            element: <RoleRoute permissions={[PERMISSIONS.USER_READ_ANY]} />,
            children: [{ path: 'admin/users', element: withSuspense(AdminUsers) }],
          },

          /**
           * The affiliate console.
           *
           * Gated on AFFILIATE_READ_ANY - the permission `GET /admin/affiliates`
           * actually requires - rather than on ADMIN_PANEL_ACCESS, so the client
           * gate says exactly what the API enforces. The decision and
           * configuration calls additionally require AFFILIATE_MANAGE and
           * COMMISSION_MANAGE; the server checks those, so a narrower console
           * role would reach the page and be refused the action rather than
           * being shown a screen that cannot load at all.
           */
          {
            element: <RoleRoute permissions={[PERMISSIONS.AFFILIATE_READ_ANY]} />,
            children: [
              { path: 'admin/affiliates', element: withSuspense(AdminAffiliateReview) },
            ],
          },
          // Phase 3. Business buyer verification — the permission the API checks.
          {
            element: <RoleRoute permissions={[PERMISSIONS.B2B_BUYER_VERIFY]} />,
            children: [{ path: 'admin/business-buyers', element: withSuspense(AdminBusinessBuyers) }],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.ORDER_READ_ANY]} />,
            children: [{ path: 'admin/orders', element: withSuspense(AdminOrders) }],
          },
          {
            // Reading needs ORDER_READ_ANY, as on the server. The status
            // override on the detail page also needs DISPUTE_MANAGE, checked on
            // the page and by POST /admin/replacements/:id/status.
            element: <RoleRoute permissions={[PERMISSIONS.ORDER_READ_ANY]} />,
            children: [
              { path: 'admin/replacements', element: withSuspense(AdminReplacements) },
              {
                path: 'admin/replacements/:replacementId',
                element: withSuspense(AdminReplacementDetail),
              },
            ],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.INVENTORY_MANAGE]} />,
            children: [{ path: 'admin/inventory', element: withSuspense(AdminInventory) }],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.B2B_READ_ANY]} />,
            children: [{ path: 'admin/b2b', element: withSuspense(AdminB2B) }],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.DISPUTE_MANAGE]} />,
            children: [{ path: 'admin/disputes', element: withSuspense(AdminDisputes) }],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.AUDIT_LOG_READ]} />,
            children: [{ path: 'admin/audit', element: withSuspense(AdminAudit) }],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.PLATFORM_SETTINGS_READ]} />,
            children: [{ path: 'admin/settings', element: withSuspense(AdminSettings) }],
          },
          // The annual vendor platform fee. Seen on PLATFORM_SETTINGS_READ; each
          // change is checked again by the server against its own permission.
          {
            element: <RoleRoute permissions={[PERMISSIONS.PLATFORM_SETTINGS_READ]} />,
            children: [{ path: 'admin/platform-fee', element: withSuspense(AdminPlatformFee) }],
          },
          // SaaS S2. Seen on PLATFORM_SETTINGS_READ; switching needs PLATFORM_FEATURES_MANAGE.
          {
            element: <RoleRoute permissions={[PERMISSIONS.PLATFORM_SETTINGS_READ]} />,
            children: [{ path: 'admin/features', element: withSuspense(AdminFeatureControls) }],
          },
          // SaaS S5. Sellers' stores. The API also needs the `stores` switch.
          {
            element: <RoleRoute permissions={[PERMISSIONS.STORE_READ_ANY]} />,
            children: [
              { path: 'admin/stores', element: withSuspense(AdminStores) },
              { path: 'admin/stores/:storeId', element: withSuspense(AdminStoreDetail) },
              { path: 'admin/stores/:storeId/design', element: withSuspense(AdminStoreDesignPreview) },
            ],
          },

          /**
           * Phase K, admin side. Three separate permissions for three genuinely
           * different jobs: reading the ledger, seeing payouts, and
           * investigating the ones nobody is sure about.
           */
          {
            element: <RoleRoute permissions={[PERMISSIONS.SETTLEMENT_READ_ANY]} />,
            children: [
              { path: 'admin/settlements', element: withSuspense(AdminSettlementOverview) },
            ],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.PAYOUT_READ_ANY]} />,
            children: [{ path: 'admin/payouts', element: withSuspense(AdminPayouts) }],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.RECONCILIATION_MANAGE]} />,
            children: [
              { path: 'admin/reconciliation', element: withSuspense(AdminReconciliation) },
            ],
          },

          /**
           * Phase L, admin side. Reading delivery records and rewriting the
           * text that goes out under the platform's name are different
           * capabilities, so they are different permissions and different
           * screens.
           */
          {
            element: <RoleRoute permissions={[PERMISSIONS.NOTIFICATION_READ_ANY]} />,
            children: [
              {
                path: 'admin/notification-delivery',
                element: withSuspense(AdminNotificationDeliveries),
              },
            ],
          },
          {
            element: <RoleRoute permissions={[PERMISSIONS.NOTIFICATION_TEMPLATE_MANAGE]} />,
            children: [
              {
                path: 'admin/notification-templates',
                element: withSuspense(AdminNotificationTemplates),
              },
            ],
          },

          // Permission-scoped areas are added here as modules land, e.g.:
          // {
          //   element: <RoleRoute permissions={[PERMISSIONS.CATALOG_MANAGE]} />,
          //   children: [{ path: 'vendor/products', element: withSuspense(VendorProducts) }],
          // },
        ],
      },

      // --- Catch-all -------------------------------------------------------
      { path: '*', element: withSuspense(NotFound) },
    ],
  },
]);

export default router;
