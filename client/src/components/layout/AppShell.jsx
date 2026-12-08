import { Outlet, useLocation } from 'react-router-dom';
import Navbar from './Navbar';
import Footer from './Footer';
import AdminNav from './AdminNav';
import { ShoppingBar } from './ShoppingMode';
import { ReferralCapture } from '@/features/affiliate/ReferralCapture';
import { SessionNotice } from '@/features/auth/SessionNotice';
import { AssistantProvider } from '@/features/assistant/AssistantProvider';
import { useScrollToTopOnNavigate } from '@/hooks/useScrollToTopOnNavigate';
import { cn } from '@/lib/cn';

/**
 * The frame every page renders inside.
 *
 * Used as a layout route, so the navbar and footer are not remounted on
 * navigation and only <Outlet /> changes. The skip link is the first focusable
 * element on the page, which is what lets keyboard users bypass the nav.
 *
 * `ReferralCapture` renders nothing. It lives here because a referral link can
 * land on ANY page, and the shell is the one component guaranteed to be mounted
 * when it does. Attribution itself happens server-side against the
 * authenticated account — see the component's own note.
 */
export function AppShell() {
  // The console's section nav appears only inside /admin. Rendering it globally
  // would put eleven administrative links above every storefront page, and
  // AdminNav's own permission filter would then be the only thing hiding them —
  // one gate where there should be two.
  const { pathname } = useLocation();
  const showAdminNav = pathname.startsWith('/admin');

  // The shell is the one component mounted across every navigation, so it is
  // where "a new page starts at its top" is decided — once, for every route.
  useScrollToTopOnNavigate();

  /**
   * Two grounds, one design. Shopping — the home page, the catalogue, a
   * product, signing in — sits on white, where images carry the page. Every
   * workspace — cart, checkout, orders, account, wholesale, selling, the
   * console — sits on a faintly tinted canvas, so its cards read as the
   * objects they are. Purely a background: nothing about the route changes.
   */
  const onWhite =
    pathname === '/' ||
    pathname.startsWith('/products') ||
    pathname === '/login' ||
    pathname === '/register';

  /**
   * The wholesale side's canvas is trade steel rather than the storefront's
   * teal-grey, so a buyer can tell from the page itself — not only from the
   * header — that the prices in front of them are wholesale.
   */
  const onTrade = pathname === '/b2b' || pathname.startsWith('/b2b/');

  return (
    <div
      className={cn(
        'flex min-h-screen flex-col',
        onTrade ? 'bg-trade-50' : onWhite ? 'bg-surface' : 'bg-surface-muted',
      )}
    >
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-full focus:bg-brand-600 focus:px-4 focus:py-2 focus:text-white"
      >
        Skip to content
      </a>

      <ReferralCapture />

      {/* "Ask AI": the floating button and its panel, for signed-in shoppers. */}
      <AssistantProvider>
        <Navbar />
        <SessionNotice className="mx-auto w-full max-w-7xl px-4 pt-4 sm:px-6" />
        <ShoppingBar />
        {showAdminNav ? (
          <>
            {/* The console: a compact section bar on small screens; from `lg`,
                a full-height sidebar flush with the page's left edge, and the
                page centred in the width that remains. */}
            <AdminNav variant="compact" />
            <div className="flex w-full flex-1">
              <AdminNav variant="sidebar" />
              <main id="main-content" className="min-w-0 flex-1 py-8">
                <Outlet />
              </main>
            </div>
          </>
        ) : (
          <main id="main-content" className="flex-1 py-8">
            <Outlet />
          </main>
        )}

        <Footer />
      </AssistantProvider>
    </div>
  );
}

export default AppShell;
