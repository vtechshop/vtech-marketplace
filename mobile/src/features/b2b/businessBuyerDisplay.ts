import type { BuyerApplicationStatus } from './useBusinessBuyerApplication';

/**
 * Phase 3 — how a business buyer application's state reads, in one place for
 * the account screen, the wholesale notice and the admin console.
 */

type Tone = 'neutral' | 'brand' | 'success' | 'warning' | 'danger';

const STATUS: Record<BuyerApplicationStatus, { label: string; tone: Tone }> = {
  DRAFT: { label: 'Not submitted', tone: 'neutral' },
  PENDING: { label: 'Under review', tone: 'brand' },
  CHANGES_REQUESTED: { label: 'Changes needed', tone: 'warning' },
  APPROVED: { label: 'Approved', tone: 'success' },
  REJECTED: { label: 'Not approved', tone: 'danger' },
  REVOKED: { label: 'Access withdrawn', tone: 'danger' },
};

export const buyerStatusLabel = (status: string) =>
  STATUS[status as BuyerApplicationStatus]?.label ?? status;

export const buyerStatusTone = (status: string): Tone =>
  STATUS[status as BuyerApplicationStatus]?.tone ?? 'neutral';

export const DOCUMENT_LABELS: Record<string, string> = {
  PAN_CARD: 'PAN card',
  GST_CERTIFICATE: 'GST registration certificate',
  PARTNERSHIP_DEED: 'Partnership deed',
  UDYAM_CERTIFICATE: 'Udyam registration certificate',
  SHOP_ESTABLISHMENT_LICENCE: 'Shop & Establishment licence',
  TRADE_LICENCE: 'Trade licence',
  INCORPORATION_CERTIFICATE: 'Certificate of incorporation',
  MASKED_AADHAAR: 'Aadhaar (masked copy)',
};

/** What the wholesale screens say to an account that cannot buy yet (website: BecomeBusinessBuyer). */
export const VERIFICATION_TEXT: Record<string, { title: string; text: string; action: string }> = {
  NONE: {
    title: 'Business buyer verification',
    text: 'Apply with your PAN card and GST certificate to buy wholesale.',
    action: 'Apply on your account page',
  },
  DRAFT: {
    title: 'Finish your business buyer application',
    text: 'Add your documents and submit it for review.',
    action: 'Continue your application',
  },
  PENDING: {
    title: 'Your business buyer application is being reviewed',
    text: 'Wholesale buying opens once it is approved.',
    action: 'View your application',
  },
  CHANGES_REQUESTED: {
    title: 'Your business buyer application needs changes',
    text: 'Update it and submit it again.',
    action: 'Update your application',
  },
  REJECTED: {
    title: 'Your business buyer application was not approved',
    text: 'See the reason on your account page.',
    action: 'View your application',
  },
  REVOKED: {
    title: 'Your business buyer access was withdrawn',
    text: 'See the reason on your account page.',
    action: 'View your application',
  },
  APPROVED: {
    title: 'Your business buyer application is approved',
    text: 'Sign out and in again if wholesale buying has not opened yet.',
    action: 'View your application',
  },
};
