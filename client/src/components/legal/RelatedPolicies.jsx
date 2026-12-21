import { Link } from 'react-router-dom';
import { List } from './LegalPageLayout';

/**
 * The policies a buyer reads together — the Terms, the Privacy Policy and the
 * three order policies — as a list of links, less the page it is printed on.
 *
 * The Return & Replacement, Refund and Cancellation policies each print it, so
 * the three always point at one another and at the Terms and Privacy Policy.
 * The app's copy is `mobile/src/features/legal/content/relatedPolicies.ts`.
 */
const RELATED_POLICIES = [
  { to: '/terms', label: 'Terms & Conditions' },
  { to: '/privacy', label: 'Privacy Policy' },
  { to: '/return-replacement-policy', label: 'Return & Replacement Policy' },
  { to: '/refund-policy', label: 'Refund Policy' },
  { to: '/cancellation-policy', label: 'Cancellation Policy' },
];

export function RelatedPolicies({ current }) {
  return (
    <List>
      {RELATED_POLICIES.filter((policy) => policy.to !== current).map((policy) => (
        <li key={policy.to}>
          <Link to={policy.to}>{policy.label}</Link>
        </li>
      ))}
    </List>
  );
}

export default RelatedPolicies;
