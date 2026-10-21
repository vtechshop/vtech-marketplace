import type { Tone } from '../finance/display';
import { titleCase } from '../finance/display';

/**
 * How a campaign, an auction and a piece of creative READ.
 *
 * Mirrors of `features/ads/campaignDisplay.js` and the label tables in
 * `pages/admin/AdminSpaceAuctions.jsx` and `AdminSpaceContentReview.jsx`, so a
 * status is the same word and the same colour on the website and here.
 */

/* -------------------------------------------------------------------------- *
 * Campaigns
 * -------------------------------------------------------------------------- */

const CAMPAIGN_LABELS: Record<string, string> = {
  DRAFT: 'Draft',
  SUBMITTED: 'In review',
  APPROVED: 'Scheduled',
  ACTIVE: 'Running',
  PAUSED: 'Paused',
  ENDED: 'Ended',
  REJECTED: 'Not approved',
};

const CAMPAIGN_TONES: Record<string, Tone> = {
  DRAFT: 'neutral',
  SUBMITTED: 'warning',
  APPROVED: 'brand',
  ACTIVE: 'success',
  PAUSED: 'warning',
  ENDED: 'neutral',
  REJECTED: 'danger',
};

export const campaignLabel = (status: string): string => CAMPAIGN_LABELS[status] ?? titleCase(status);
export const campaignTone = (status: string): Tone => CAMPAIGN_TONES[status] ?? 'neutral';

export const CAMPAIGN_STATUS_FILTERS = [
  { value: 'SUBMITTED', label: 'Awaiting review' },
  { value: '', label: 'All campaigns' },
  { value: 'ACTIVE', label: 'Running' },
  { value: 'APPROVED', label: 'Scheduled' },
  { value: 'PAUSED', label: 'Paused' },
  { value: 'REJECTED', label: 'Not approved' },
  { value: 'ENDED', label: 'Ended' },
];

/* -------------------------------------------------------------------------- *
 * Sponsored spaces
 * -------------------------------------------------------------------------- */

export const PLACEMENTS = [
  { value: 'HOME', label: 'Home page' },
  { value: 'CATEGORY', label: 'Category page' },
];

export const placementLabel = (placement: string): string =>
  placement === 'HOME' ? 'Home page' : 'Category page';

/* -------------------------------------------------------------------------- *
 * Auctions
 * -------------------------------------------------------------------------- */

export const AUCTION_STATUS_FILTERS = [
  { value: '', label: 'All statuses' },
  { value: 'SCHEDULED', label: 'Scheduled' },
  { value: 'OPEN', label: 'Open for bids' },
  { value: 'CLOSED', label: 'Closed, awaiting award' },
  { value: 'AWARDED', label: 'Awarded' },
  { value: 'UNSOLD', label: 'Unsold' },
  { value: 'CANCELLED', label: 'Cancelled' },
];

const AUCTION_TONES: Record<string, Tone> = {
  SCHEDULED: 'neutral',
  OPEN: 'info',
  CLOSED: 'warning',
  AWARDED: 'success',
  UNSOLD: 'neutral',
  CANCELLED: 'danger',
};

const AUCTION_LABELS: Record<string, string> = {
  SCHEDULED: 'Scheduled',
  OPEN: 'Open',
  CLOSED: 'Closed',
  AWARDED: 'Awarded',
  UNSOLD: 'Unsold',
  CANCELLED: 'Cancelled',
};

export const auctionLabel = (status: string): string => AUCTION_LABELS[status] ?? titleCase(status);
export const auctionTone = (status: string): Tone => AUCTION_TONES[status] ?? 'neutral';

/* -------------------------------------------------------------------------- *
 * Creative
 * -------------------------------------------------------------------------- */

export const CONTENT_STATUS_FILTERS = [
  { value: 'SUBMITTED', label: 'Awaiting review' },
  { value: 'APPROVED', label: 'Approved' },
  { value: 'REJECTED', label: 'Changes requested' },
  { value: 'DRAFT', label: 'Draft' },
];
