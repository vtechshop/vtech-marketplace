import type { Block } from '../types';

/**
 * The policies a buyer reads together, less the page it is printed on —
 * `client/src/components/legal/RelatedPolicies.jsx`, link for link.
 *
 * The Return & Replacement, Refund and Cancellation policies each end with it,
 * so the three always point at one another and at the Terms and Privacy Policy.
 */
export const RELATED_POLICIES: { to: string; label: string }[] = [
  { to: '/terms', label: 'Terms & Conditions' },
  { to: '/privacy', label: 'Privacy Policy' },
  { to: '/return-replacement-policy', label: 'Return & Replacement Policy' },
  { to: '/refund-policy', label: 'Refund Policy' },
  { to: '/cancellation-policy', label: 'Cancellation Policy' },
];

/** The list block, without the page it is printed on. */
export const relatedPolicies = (current: string): Block => ({
  list: RELATED_POLICIES.filter((policy) => policy.to !== current).map((policy) => [
    { link: policy.label, to: policy.to },
  ]),
});
