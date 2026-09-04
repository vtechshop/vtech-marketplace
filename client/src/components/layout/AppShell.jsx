import { Outlet, useLocation } from 'react-router-dom';
import Navbar from './Navbar';
import Footer from './Footer';
import AdminNav from './AdminNav';
import { ReferralCapture } from '@/features/affiliate/ReferralCapture';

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
  const showAdminNav = useLocation().pathname.startsWith('/admin');

  return (
    <div className="flex min-h-screen flex-col">
      <a
        href="#main-content"
        className="sr-only focus:not-sr-only focus:absolute focus:left-4 focus:top-4 focus:z-50 focus:rounded-md focus:bg-brand-600 focus:px-4 focus:py-2 focus:text-white"
      >
        Skip to content
      </a>

      <ReferralCapture />

      <Navbar />
      {showAdminNav && <AdminNav />}

      <main id="main-content" className="flex-1 py-8">
        <Outlet />
      </main>

      <Footer />
    </div>
  );
}

export default AppShell;
