import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { NavLink, useLocation } from 'react-router-dom';
import { cn } from '@/lib/cn';
import { useAuth } from '@/features/auth/useAuth';
import { ADMIN_GROUPS, ADMIN_ICON_PATHS, ADMIN_SECTIONS } from './adminSections';
import { usePlatformFeatures } from '@/features/platform/usePlatformFeatures';

/**
 * The console's own navigation.
 *
 * ONE LINK PER PERMISSION, NOT ONE PER SCREEN
 * -------------------------------------------
 * Each entry names the permission its screen's endpoints actually require, and
 * an operator only sees the links they can use. That is a courtesy rather than
 * a control — the server re-authorises every request — but it is the right
 * courtesy: offering somebody a page that will answer 403 teaches them to
 * ignore errors.
 *
 * It also means a narrower operations role added later gets a sensible console
 * for free, rather than a wall of links that mostly fail. The list itself lives
 * in `adminSections.js`, so the console home links by the same gates.
 *
 * TWO PRESENTATIONS OF THE SAME LINKS
 * -----------------------------------
 * From the `lg` breakpoint, a full-height sidebar grouped under headings.
 * Below it, one compact bar naming the current section, which opens the same grouped list.
 * Exactly one is displayed at any width; the other is `display: none`, so it
 * is out of the accessibility tree and nobody hears the links twice.
 */
export function AdminNav({ variant }) {
  const { hasPermission } = useAuth();
  const { data: features } = usePlatformFeatures();
  const visible = ADMIN_SECTIONS.filter(
    (section) => hasPermission(section.permission) && (!section.feature || features?.[section.feature] === true),
  );

  if (visible.length === 0) return null;

  const groups = ADMIN_GROUPS.map((group) => ({
    ...group,
    sections: visible.filter((section) => section.group === group.key),
  })).filter((group) => group.sections.length > 0);

  // The shell places the two: the bar above the page, the sidebar beside it.
  return variant === 'sidebar' ? (
    <SidebarConsoleNav groups={groups} />
  ) : (
    <CompactConsoleNav groups={groups} visible={visible} />
  );
}

/* -------------------------------------------------------------------------- */

/**
 * The desktop console navigation: a full-height column, flush with the page.
 *
 * The column itself stretches with the page (so its surface and border run
 * all the way down), and inside it a sticky panel exactly as tall as the
 * viewport below the global header. That height is MEASURED from the header,
 * not assumed: the header grows to two rows when its links do not fit one,
 * and a hard-coded offset would leave a gap or hide the bottom links then.
 *
 * THE COLUMN IS TINTED, THE WORKSPACE IS NOT. Under the deep brand header the
 * sidebar takes the palest step of the same brand colour, so it reads as the
 * console's navigation rather than as more page; the workspace beside it stays
 * white. The current section is the one solid brand item in the column.
 */
function SidebarConsoleNav({ groups }) {
  const top = useStickyHeaderHeight();

  return (
    <nav
      aria-label="Console sections"
      className="hidden w-56 shrink-0 border-r border-brand-200 bg-brand-50 lg:block xl:w-60"
    >
      <div
        className="sticky flex flex-col"
        // Never taller than its own column: on a short page the column ends
        // at the footer, and the panel must end there too, not run over it.
        style={{ top, height: `calc(100dvh - ${top}px)`, maxHeight: '100%' }}
      >
        <div className="flex items-center gap-2.5 border-b border-brand-200 px-4 py-3">
          <span
            aria-hidden="true"
            className="grid size-8 shrink-0 place-items-center rounded-lg bg-brand-900 text-white"
          >
            <SectionIcon name="console" className="size-4" />
          </span>
          <span className="flex min-w-0 flex-col leading-tight">
            <span className="text-sm font-semibold text-ink">Console</span>
            <span className="truncate text-xs text-brand-800">Platform administration</span>
          </span>
        </div>

        {/* Scrolls only if the links outgrow the viewport; otherwise it is
            simply the rest of the column. */}
        <div className="min-h-0 flex-1 overflow-y-auto px-3 pt-1 pb-3 [scrollbar-width:thin]">
          {groups.map((group) => (
            <div key={group.key} className="border-b border-brand-200/70 py-2 last:border-0">
              <p className="px-2.5 pb-1 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-brand-800">
                {group.label}
              </p>
              <ul className="flex flex-col gap-0.5">
                {group.sections.map((section) => (
                  <li key={section.to}>
                    <NavLink
                      to={section.to}
                      className={({ isActive }) =>
                        cn(
                          'relative flex items-center gap-2.5 rounded-lg px-2.5 py-[0.3125rem] text-sm no-underline transition-colors hover:no-underline',
                          'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-brand-600',
                          isActive
                            ? 'bg-brand-700 font-semibold text-white hover:text-white'
                            : 'font-medium text-ink-soft hover:bg-brand-100 hover:text-ink',
                        )
                      }
                    >
                      {({ isActive }) => (
                        <>
                          <SectionIcon
                            name={section.to}
                            className={cn('size-4', isActive ? 'text-white' : 'text-brand-700')}
                          />
                          {section.label}
                        </>
                      )}
                    </NavLink>
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    </nav>
  );
}

/**
 * The height of the page's sticky global header, kept current as it changes
 * (one row or two, a font arriving late). Found by what it is — the sticky
 * `header` — rather than by a class name the navbar could rename.
 */
function useStickyHeaderHeight() {
  const [height, setHeight] = useState(0);

  useLayoutEffect(() => {
    const header = [...document.querySelectorAll('header')].find(
      (element) => getComputedStyle(element).position === 'sticky',
    );
    if (!header) return undefined;

    const measure = () => setHeight(Math.round(header.getBoundingClientRect().height));
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(header);
    return () => observer.disconnect();
  }, []);

  return height;
}

/**
 * The bar below the `lg` breakpoint: where you are, and the way to anywhere
 * else in the console. The panel closes itself on navigation (it is keyed to
 * the path it was opened on), on Escape, and on a click outside it.
 */
function CompactConsoleNav({ groups, visible }) {
  const { pathname } = useLocation();
  const [openOn, setOpenOn] = useState(null);
  const open = openOn === pathname;
  const panelId = useId();
  const rootRef = useRef(null);

  const current =
    visible.find((section) => pathname === section.to || pathname.startsWith(`${section.to}/`)) ??
    visible[0];

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event) => {
      if (event.key === 'Escape') setOpenOn(null);
    };
    const onClick = (event) => {
      if (!rootRef.current?.contains(event.target)) setOpenOn(null);
    };
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onClick);
    return () => {
      document.removeEventListener('keydown', onKey);
      document.removeEventListener('mousedown', onClick);
    };
  }, [open]);

  return (
    <nav aria-label="Console sections" className="border-b border-brand-200 bg-brand-50 lg:hidden">
      <div ref={rootRef} className="relative mx-auto w-full max-w-7xl px-4 py-2 sm:px-6 lg:px-8">
        <button
          type="button"
          aria-expanded={open}
          aria-controls={panelId}
          onClick={() => setOpenOn(open ? null : pathname)}
          className="flex w-full min-w-0 cursor-pointer items-center gap-3 rounded-xl border border-brand-200 bg-surface px-3 py-2 text-left transition-colors hover:border-brand-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600 sm:w-auto sm:min-w-72"
        >
          <span aria-hidden="true" className="grid size-7 shrink-0 place-items-center rounded-lg bg-brand-900 text-white">
            <SectionIcon name="console" className="size-3.5" />
          </span>
          <span className="flex min-w-0 flex-1 flex-col leading-tight">
            <span className="text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-brand-800">
              Console
            </span>
            <span className="truncate text-sm font-semibold text-ink">{current.label}</span>
          </span>
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
            strokeLinejoin="round"
            className={cn('size-4 shrink-0 text-muted transition-transform', open && 'rotate-180')}
          >
            <path d="m6 9 6 6 6-6" />
          </svg>
        </button>

        {open && (
          <div
            id={panelId}
            className="absolute inset-x-4 top-full z-30 mt-1 max-h-[70vh] overflow-y-auto rounded-2xl border border-brand-200 bg-brand-50 p-3 shadow-lift sm:inset-x-6 lg:inset-x-8"
          >
            <div className="grid gap-x-4 gap-y-3 sm:grid-cols-2 lg:grid-cols-3">
              {groups.map((group) => (
                <div key={group.key} className="min-w-0">
                  <p className="px-2 pb-1 text-[0.6875rem] font-semibold uppercase tracking-[0.08em] text-brand-800">
                    {group.label}
                  </p>
                  <ul className="flex flex-col gap-0.5">
                    {group.sections.map((section) => (
                      <li key={section.to}>
                        <NavLink
                          to={section.to}
                          className={({ isActive }) =>
                            cn(
                              'flex items-center gap-2.5 rounded-lg px-2 py-2 text-sm no-underline hover:no-underline',
                              'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-brand-600',
                              isActive
                                ? 'bg-brand-700 font-semibold text-white hover:text-white'
                                : 'font-medium text-ink-soft hover:bg-brand-100 hover:text-ink',
                            )
                          }
                        >
                          {({ isActive }) => (
                            <>
                              <SectionIcon
                                name={section.to}
                                className={cn('size-4', isActive ? 'text-white' : 'text-brand-700')}
                              />
                              {section.label}
                            </>
                          )}
                        </NavLink>
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
            </div>
          </div>
        )}
      </div>
    </nav>
  );
}

/* -------------------------------------------------------------------------- */


/** A console icon, by section route or by name. Shared with the console home. */
export function SectionIcon({ name, className }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={cn('shrink-0', className)}
    >
      <path d={ADMIN_ICON_PATHS[name] ?? ADMIN_ICON_PATHS.console} />
    </svg>
  );
}

export default AdminNav;
