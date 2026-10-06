/**
 * ==========================================================================
 *  THE FRAME AROUND SIGNING IN AND SIGNING UP
 * ==========================================================================
 *
 * WHAT WAS WRONG
 * --------------
 * Both pages were a `max-w-md` card in the middle of a 1920px screen: a
 * developer's form, floating in grey, saying nothing about what it is an
 * account FOR. The page had no opinion about the product on the other side of
 * it.
 *
 * WHAT THIS IS
 * ------------
 * One bounded panel, split in two. The left half says what this marketplace is
 * — retail and wholesale in one catalogue — and the right half is the form,
 * unchanged in behaviour and now sitting in something that looks deliberate.
 *
 * WHY BOUNDED RATHER THAN FULL-BLEED
 * ----------------------------------
 * These routes render inside `AppShell`, with the site's navbar above and
 * footer below. A full-viewport split screen is a lovely pattern for an app
 * whose sign-in page owns the whole window; here it would fight the chrome
 * that is already on screen. A panel that stops at `max-w-5xl` fills the
 * desktop without pretending the rest of the page is not there.
 *
 * WHAT IT DELIBERATELY IS NOT
 * ---------------------------
 * No gradient mesh, no glass, no stock photograph of a warehouse, no animation.
 * The brand side is a flat brand-coloured panel with type on it. Every one of
 * those effects would have been a decision the next person has to maintain, for
 * a page whose job is to take an email address and a password.
 *
 * THE COPY IS ABOUT WHAT THE SOFTWARE DOES
 * ----------------------------------------
 * Retail and wholesale in one catalogue, quotations from suppliers, one account
 * for both. No claims about security, uptime, scale or number of sellers — this
 * page has no way to know any of that, and a marketing sentence nobody can
 * verify is worse than an empty half-panel.
 */

/** One short capability line on the brand panel. */
function Point({ children }) {
  return (
    <li className="flex items-start gap-2.5">
      <svg
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        strokeLinejoin="round"
        className="mt-0.5 h-4 w-4 shrink-0 text-accent-300"
        aria-hidden="true"
      >
        <path d="m20 6-11 11-5-5" />
      </svg>
      <span>{children}</span>
    </li>
  );
}

export function AuthLayout({ children }) {
  return (
    <div className="mx-auto w-full max-w-5xl px-4 sm:px-6">
      <div className="overflow-hidden rounded-2xl border border-border-subtle bg-surface shadow-lift">
        <div className="grid lg:grid-cols-[1.05fr_1fr]">
          {/*
            The brand half.

            BELOW `lg` IT IS A COMPACT BAND, ENFORCED — not merely described.
            The first render of this layout put the full headline, subtitle and
            all three capability lines above the form on a phone, and "Sign in"
            started 540px down a 390px screen: a reader scrolling past marketing
            to reach the thing they came for. So on narrow screens the band is
            one headline and one line, and the capability list appears only where
            there is room beside the form rather than above it.

            NO WORDMARK HERE. The navbar already carries the site's name on every
            one of these screens; repeating it at the top of the panel put the
            same word twice in the same glance.

            `justify-center`, not `justify-between`: registration's form is
            taller, the panel stretches to match, and pinning the list to the
            bottom left a hand-width of empty blue in the middle at 1920px. The
            copy now stays together and the extra height shares out above and
            below it.
          */}
          <section className="relative isolate flex flex-col justify-center gap-8 overflow-hidden bg-brand-900 px-6 py-6 text-white sm:px-10 sm:py-8 lg:py-14 dark:bg-chrome">
            {/* Texture only: a faint dot grid, fading out toward the form. */}
            <span
              aria-hidden="true"
              className="absolute inset-0 -z-10 bg-[radial-gradient(oklch(1_0_0/0.09)_1px,transparent_1px)] [background-size:18px_18px] [mask-image:linear-gradient(to_right,black,transparent)]"
            />
            <div>
              {/* A statement, not a section heading: the page's one <h1> is the form's own. */}
              <p className="font-display text-xl font-semibold leading-tight tracking-tight sm:text-2xl lg:text-[2.125rem]">
                Retail and wholesale, in one catalogue.
              </p>
              <p className="mt-2 max-w-sm text-sm leading-relaxed text-brand-100 lg:mt-4 lg:text-[0.9375rem]">
                Shop as a customer, or buy for a business and request quotations from the same
                suppliers.
              </p>
            </div>

            <ul className="hidden flex-col gap-3.5 text-sm text-brand-50 lg:flex">
              <Point>Browse the retail storefront and order in a few steps.</Point>
              <Point>Request wholesale quotations and negotiate terms with suppliers.</Point>
              <Point>One account, whichever way you are buying.</Point>
            </ul>
          </section>

          {/* The form half. Everything the page actually does lives here. */}
          <section className="px-6 py-8 sm:px-10 lg:py-14">{children}</section>
        </div>
      </div>
    </div>
  );
}

export default AuthLayout;
