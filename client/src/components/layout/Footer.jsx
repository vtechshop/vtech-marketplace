import env from '@/config/env';
import { BrandMark } from './BrandMark';

/**
 * The foot of every page.
 *
 * It says what the platform is and whose it is, and nothing it cannot back
 * up: no ratings, seller counts or guarantees this page has no way to know.
 * It deliberately repeats none of the header's links — the header is the one
 * navigation, filtered by what the account may use, and a second copy here
 * would be a second list to keep in step with those rules.
 */
export function Footer() {
  return (
    <footer className="on-brand bg-brand-950">
      <div className="mx-auto flex max-w-7xl flex-col gap-6 px-4 py-10 sm:flex-row sm:items-end sm:justify-between sm:px-6 lg:px-8">
        <div className="flex max-w-md flex-col gap-3">
          <div className="flex items-center gap-2.5">
            <BrandMark className="size-7 rounded-[8px] ring-1 ring-white/30" />
            <span className="font-display text-base font-bold tracking-tight text-ink">
              {env.APP_NAME}
            </span>
          </div>
          <p className="text-sm leading-relaxed text-muted">
            Retail and trade buying from the same catalogue: order for yourself, or request
            quotations for your business.
          </p>
        </div>

        {/* No build mode here: "development build" is nothing a shopper can act on. */}
        <p className="text-sm text-muted">
          © {new Date().getFullYear()} {env.APP_NAME}
        </p>
      </div>
    </footer>
  );
}

export default Footer;
