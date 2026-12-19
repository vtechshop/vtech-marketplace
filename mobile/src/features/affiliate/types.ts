/**
 * What the affiliate routes send, field for field.
 *
 * Each interface names the server serializer it mirrors. Nothing here is
 * invented for the app: a field the serializer does not send is not declared,
 * so a screen cannot come to depend on it.
 */

/** `AffiliateProfile.toOwnerJSON()`. */
export interface AffiliateProfile {
  id: string;
  displayName: string;
  website: string | null;
  promotionMethod: string | null;
  referralCode: string;
  /** Null until the programme's public base URL is configured on the server. */
  referralUrl: string | null;
  /** True once the code has been followed: it is in circulation and fixed. */
  codeLocked: boolean;
  status: string;
  isActive: boolean;
  commissionRateBasisPoints: number | null;
  b2bCommissionRateBasisPoints: number | null;
  eligibleChannels: string[];
  attributionWindowDays: number | null;
  clickCount: number;
  stats: AffiliateStats;
  suspensionReason: string | null;
  /** The reason given, when an application was not approved. */
  rejectionReason?: string | null;
  createdAt: string;
  updatedAt: string;
}

/** Integer paise throughout. The server adds these up; the app only shows them. */
export interface AffiliateStats {
  referrals: number;
  conversions: number;
  pendingAmount: number;
  approvedAmount: number;
  payableAmount: number;
  paidAmount: number;
  reversedAmount: number;
  lifetimeEarned?: number;
  recomputedAt?: string | null;
}

/** `GET /affiliate/me`. Answers for somebody who has not joined, too. */
export interface AffiliateMe {
  affiliate: AffiliateProfile | null;
  isRegistered: boolean;
}

/** `Referral.toAffiliateJSON()`. No customer — `customerRef` is an opaque suffix. */
export interface AffiliateReferral {
  id: string;
  code: string;
  status: string;
  customerRef: string;
  source: string | null;
  landingPath: string | null;
  attributedAt: string;
  expiresAt: string | null;
  converted: boolean;
  convertedAt: string | null;
  createdAt: string;
}

/** `Commission.toAffiliateJSON()`. The order NUMBER, and nothing else about the sale. */
export interface AffiliateCommission {
  id: string;
  orderNumber: string | null;
  channel: string;
  /** The goods value the rate was applied to. */
  basisAmount: number;
  rateBasisPoints: number;
  /** What was earned before anything was taken back. */
  amount: number;
  reversedAmount: number;
  /** `amount` less what was reversed. The figure to show. */
  netAmount: number;
  currency: string;
  status: string;
  reversals: { id: string; amount: number; reason: string; at: string }[];
  timeline: { status: string; at: string; note?: string | null }[];
  eligibleAt: string | null;
  approvedAt: string | null;
  payableAt: string | null;
  paidAt: string | null;
  createdAt: string;
}

/** `GET /affiliate/dashboard`. */
export interface AffiliateDashboard {
  affiliate: AffiliateProfile;
  /** The rate that will actually be applied, platform default included. */
  effectiveRateBasisPoints: number;
  holdDays: number;
  attributionWindowDays: number;
  recentReferrals: AffiliateReferral[];
  recentCommissions: AffiliateCommission[];
}

/** `payoutService.affiliateBalance()`. Integer paise. */
export interface AffiliateBalance {
  currency: string;
  pending: number;
  approved: number;
  payable: number;
  /** What can actually be requested right now. */
  available: number;
  processing: number;
  paid: number;
  reversed: number;
}

/** `PayoutProfile.toSafeJSON()`. Already masked: the full number is never stored. */
export interface PayoutDestination {
  id: string;
  accountHolderName: string;
  bankName: string | null;
  maskedAccount: string;
  last4: string;
  ifsc: string;
  status: string;
  /** The server's verdict on whether money can be sent here. */
  isPayable: boolean;
  verifiedAt: string | null;
  rejectionReason: string | null;
  lastChangedAt: string | null;
  createdAt: string;
}

/** `GET /affiliate/payouts/balance`. */
export interface AffiliateBalanceResponse {
  balance: AffiliateBalance;
  destination: PayoutDestination | null;
}

/** `Payout.toPayeeJSON()`. */
export interface AffiliatePayout {
  id: string;
  payoutNumber: string;
  amount: number;
  currency: string;
  status: string;
  /** How many commissions this payout settles. */
  lineCount: number;
  destination: {
    accountHolderName: string | null;
    bankName: string | null;
    last4: string | null;
  };
  failureReason: string | null;
  timeline: { status: string; at: string; note?: string | null }[];
  requestedAt: string;
  processedAt: string | null;
  completedAt: string | null;
  createdAt: string;
}

/** `affiliateApplication` on `POST /auth/register` (`registerAffiliateSchema`). The rate and the code are the server's. */
export interface RegisterAffiliateInput {
  displayName: string;
  website?: string;
  promotionMethod?: string;
}

/** `upsertPayoutProfileSchema`. */
export interface PayoutDestinationInput {
  accountHolderName: string;
  accountNumber: string;
  confirmAccountNumber: string;
  ifsc: string;
  bankName?: string;
}
