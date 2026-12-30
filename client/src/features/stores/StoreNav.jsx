import { Link } from 'react-router-dom';
import { cn } from '@/lib/cn';

/**
 * ==========================================================================
 *  A STORE'S MENUS (SaaS S6c), as shoppers see them
 * ==========================================================================
 *
 * `store.navigation` comes from the server already drawn: the seller's header
 * and footer links resolved to the store's own paths (links to nothing left
 * out, the default menus when the seller set none), and the platform's own
 * policy pages. Null while the store builder is off: then nothing is drawn.
 *
 * Every address is an internal path. One that is not (never sent, but checked
 * anyway) is drawn as plain text. In the owner's preview (`preview`) links
 * are drawn but do not go anywhere.
 */

/** Only the marketplace's own paths: "/x", never "//host" or "https://". */
const isInternal = (href) => typeof href === 'string' && href.startsWith('/') && !href.startsWith('//');

function MenuLink({ href, preview, className, children, ...rest }) {
  if (preview || !isInternal(href)) {
    return (
      <span className={className} title={preview ? 'Links work once your design is published' : undefined} {...rest}>
        {children}
      </span>
    );
  }
  return (
    <Link to={href} className={className} {...rest}>
      {children}
    </Link>
  );
}

/** The header menu, under the store's name. */
export function StoreMenu({ navigation, preview = false, className }) {
  const items = navigation?.header ?? [];
  if (items.length === 0) return null;
  return (
    <nav aria-label="Store menu" className={cn('-mx-1 overflow-x-auto', className)} data-testid="store-menu">
      <ul className="flex min-w-max items-center gap-1">
        {items.map((item, index) => (
          <li key={`${item.link.href}-${index}`}>
            <MenuLink
              href={item.link.href}
              preview={preview}
              className="inline-flex h-9 items-center rounded-full px-3.5 text-sm font-semibold text-ink-soft transition-colors hover:bg-brand-50 hover:text-brand-700"
              data-testid="store-menu-link"
              data-kind={item.link.kind}
            >
              {item.label}
            </MenuLink>
          </li>
        ))}
      </ul>
    </nav>
  );
}

/** The footer: the seller's links, then the platform's policy pages. */
export function StoreFooter({ navigation, storeName, preview = false }) {
  if (!navigation) return null;
  const links = navigation.footer ?? [];
  const policies = navigation.policies ?? [];
  return (
    <footer className="mt-4 flex flex-col gap-5 border-t border-border-subtle pt-6" data-testid="store-footer">
      {links.length > 0 && (
        <nav aria-label="Store links">
          <ul className="flex flex-wrap gap-x-6 gap-y-2">
            {links.map((item, index) => (
              <li key={`${item.link.href}-${index}`}>
                <MenuLink
                  href={item.link.href}
                  preview={preview}
                  className="text-sm font-semibold text-ink hover:text-brand-700"
                  data-testid="store-footer-link"
                  data-kind={item.link.kind}
                >
                  {item.label}
                </MenuLink>
              </li>
            ))}
          </ul>
        </nav>
      )}
      {policies.length > 0 && (
        <div className="flex flex-col gap-2">
          <p className="text-xs text-muted">
            Orders from {storeName ?? 'this store'} follow Khirana Mart&rsquo;s policies:
          </p>
          <nav aria-label="Marketplace policies">
            <ul className="flex flex-wrap gap-x-5 gap-y-1.5" data-testid="store-footer-policies">
              {policies.map((policy) => (
                <li key={policy.key}>
                  <MenuLink
                    href={policy.href}
                    preview={false}
                    className="text-xs font-medium text-ink-soft underline-offset-2 hover:underline"
                    data-testid={`store-policy-${policy.key}`}
                  >
                    {policy.label}
                  </MenuLink>
                </li>
              ))}
            </ul>
          </nav>
        </div>
      )}
    </footer>
  );
}
