import { Link } from 'react-router-dom';
import env from '@/config/env';
import { legal } from '@/config/legal';
import { BrandMark } from './BrandMark';

/**
 * The foot of every page.
 *
 * It says what the platform is and whose it is, and nothing it cannot back
 * up: no ratings, seller counts or guarantees this page has no way to know.
 * It deliberately repeats none of the header's links — the header is the one
 * navigation, filtered by what the account may use, and a second copy here
 * would be a second list to keep in step with those rules.
 *
 * The help and legal links are the exception that is not a copy: they are
 * for everybody, signed in or not, and live nowhere in the header.
 *
 * The line under the brand says who operates the marketplace — VTech, with its
 * GSTIN (`config/business.js`) — because a shopper should be able to see that
 * on every page, not only inside a policy.
 */

/** Help for buyers and sellers, in the order they are listed. */
const HELP_LINKS = [
  { to: '/about', label: `About ${env.APP_NAME}` },
  { to: '/contact', label: 'Contact Us' },
  { to: '/shipping-policy', label: 'Shipping & Delivery' },
  { to: '/return-replacement-policy', label: 'Return & Replacement' },
  { to: '/refund-policy', label: 'Refund Policy' },
  { to: '/cancellation-policy', label: 'Cancellation Policy' },
  { to: '/account-deletion', label: 'Delete your account' },
];

/** The legal pages, in the order they are listed. Add the next one here. */
const LEGAL_LINKS = [
  { to: '/terms', label: 'Terms & Conditions' },
  { to: '/privacy', label: 'Privacy Policy' },
  { to: '/seller-terms', label: 'Seller Terms' },
];

function LinkList({ label, links }) {
  return (
    <nav aria-label={label}>
      <ul className="flex flex-wrap gap-x-5 gap-y-2 sm:justify-end">
        {links.map((link) => (
          <li key={link.to}>
            <Link
              to={link.to}
              className="text-sm font-medium text-ink-soft no-underline hover:text-ink hover:underline"
            >
              {link.label}
            </Link>
          </li>
        ))}
      </ul>
    </nav>
  );
}

export function Footer() {
  return (
    <footer className="on-brand bg-brand-950">
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-10 sm:flex-row sm:items-end sm:justify-between sm:px-6 lg:px-8">
        <div className="flex max-w-md flex-col gap-3">
          <div className="flex items-center gap-2.5">
            <BrandMark className="h-9" />
            <span className="font-display text-base font-bold tracking-tight text-ink">
              {env.APP_NAME}
            </span>
          </div>
          <p className="text-sm leading-relaxed text-muted">
            Retail and trade buying from the same catalogue: order for yourself, or request
            quotations for your business.
          </p>
          {legal.entityName && (
            <p className="text-xs leading-relaxed text-muted" data-testid="footer-operator">
              Operated by {legal.entityName}
              {legal.gstin ? ` · GSTIN ${legal.gstin}` : ''}
            </p>
          )}
        </div>

        <div className="flex flex-col gap-3 sm:items-end">
          <LinkList label="Help" links={HELP_LINKS} />
          <LinkList label="Legal" links={LEGAL_LINKS} />
          {/* No build mode here: "development build" is nothing a shopper can act on. */}
          <p className="text-sm text-muted">
            © {new Date().getFullYear()} {env.APP_NAME}
          </p>
        </div>
      </div>
    </footer>
  );
}

export default Footer;
