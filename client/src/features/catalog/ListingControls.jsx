import { useId, useRef } from 'react';
import { Button } from '@/components/ui/Button';
import { Skeleton } from '@/components/ui/Skeleton';
import { useDialog } from '@/hooks/useDialog';
import { cn } from '@/lib/cn';

/**
 * The product listing's controls, shared by the retail listing and the
 * wholesale catalogue so the two behave as one: the toolbar's search box,
 * "Filters" button and sort menu, the row of active filters, and the filter
 * drawer with the pieces its panels are built from.
 *
 * Each page keeps its own filters, state and data — what is filtered and how
 * is the page's business. What they look like and how the drawer opens,
 * traps focus and closes is defined here, once.
 */

/** The toolbar's search box. The page decides what typing does; there is no submit button. */
export function ListingSearchField({ id, label = 'Search', placeholder, value, onChange, className }) {
  return (
    <form onSubmit={(event) => event.preventDefault()} className={cn('relative min-w-0', className)}>
      <label htmlFor={id} className="sr-only">
        {label}
      </label>
      <svg
        aria-hidden="true"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
        className="pointer-events-none absolute left-3.5 top-1/2 size-4 -translate-y-1/2 text-muted"
      >
        <circle cx="11" cy="11" r="7" />
        <path d="m20 20-3.5-3.5" />
      </svg>
      <input
        id={id}
        name="q"
        type="search"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        className="h-10 w-full rounded-lg border border-border-strong bg-surface pl-10 pr-3.5 text-sm text-ink placeholder:text-muted/80 transition-[border-color,box-shadow,background-color] hover:border-ink/30 focus:border-brand-600 focus:bg-surface focus:outline-none focus:ring-4 focus:ring-brand-600/15"
      />
    </form>
  );
}

/** "Sort by" and its menu — the label shows from `sm`, the menu always carries it. */
export function ListingSortSelect({ id, value, onChange, options }) {
  return (
    <>
      <label htmlFor={id} className="hidden shrink-0 text-sm font-medium text-muted sm:block">
        Sort by
      </label>
      <select
        id={id}
        name="sort"
        aria-label="Sort by"
        value={value}
        onChange={(event) => onChange(event.target.value)}
        className="field-select h-10 min-w-0 flex-1 cursor-pointer rounded-lg border border-border-strong bg-surface pl-3.5 text-sm font-medium text-ink transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15 sm:w-52 sm:flex-none"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </>
  );
}

/**
 * The filters in force, one removable chip each, then "Clear all". Nothing is
 * drawn while there are none.
 */
export function ActiveFilterChips({ filters, onRemove, onClearAll }) {
  if (filters.length === 0) return null;
  return (
    <div className="-mt-1 flex flex-wrap items-center gap-2">
      <span className="text-xs font-semibold uppercase tracking-[0.08em] text-muted">Active</span>
      {filters.map((filter) => (
        <button
          key={filter.key}
          type="button"
          onClick={() => onRemove(filter)}
          className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-brand-200 bg-brand-50 pl-3 pr-2 text-sm font-semibold text-brand-800 transition-colors hover:border-brand-400"
          aria-label={`Remove filter ${filter.label}`}
        >
          {filter.label}
          <svg
            aria-hidden="true"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.2"
            strokeLinecap="round"
            className="size-3.5"
          >
            <path d="M6 6l12 12M18 6 6 18" />
          </svg>
        </button>
      ))}
      <Button variant="ghost" size="sm" onClick={onClearAll}>
        Clear all
      </Button>
    </div>
  );
}

/**
 * A single-choice list: real radio buttons, drawn as rows with a count.
 *
 * An option with `heading: true` is a label between rows, not a choice — for
 * a list grouped under parents that cannot themselves be picked.
 */
export function RadioList({ name, label, value, onChange, options, marker }) {
  const groupId = useId();
  return (
    <div role="radiogroup" aria-labelledby={`${groupId}-label`} className="flex flex-col gap-0.5">
      <span id={`${groupId}-label`} className="sr-only">
        {label}
      </span>
      {options.map((option) => {
        if (option.heading) {
          return (
            <p
              key={`heading-${option.id ?? option.name}`}
              className="px-2 pt-2.5 pb-1 text-[0.6875rem] font-semibold uppercase tracking-[0.06em] break-words text-muted"
            >
              {option.name}
            </p>
          );
        }
        const selected = (value || '') === option.id;
        return (
          <label
            key={option.id || 'all'}
            className={cn(
              'flex min-h-10 cursor-pointer items-center gap-2.5 rounded-lg px-2 py-1.5 text-sm transition-colors',
              option.child && 'pl-5',
              selected ? 'bg-brand-50 font-semibold text-brand-800' : 'text-ink-soft hover:bg-surface-muted hover:text-ink',
            )}
          >
            <input
              type="radio"
              name={name}
              value={option.id}
              checked={selected}
              onChange={() => onChange(option.id)}
              className="size-4 shrink-0 cursor-pointer accent-brand-600 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-500"
            />
            {marker?.(option)}
            <span className="min-w-0 flex-1 break-words">{option.name}</span>
            {option.count != null && <Count value={option.count} />}
          </label>
        );
      })}
    </div>
  );
}

/** A labelled section of the panel. */
export function FilterSection({ title, aside, children }) {
  return (
    <div className="min-w-0 px-4 py-4 sm:px-5">
      <div className="mb-2.5 flex items-baseline justify-between gap-2">
        <p className="text-xs font-semibold uppercase tracking-[0.08em] text-ink">{title}</p>
        {aside}
      </div>
      {children}
    </div>
  );
}

/** A server-provided count, right-aligned in its row. */
export function Count({ value }) {
  return (
    <span className="shrink-0 rounded-full bg-surface-muted px-2 py-px text-xs font-medium text-muted tabular-nums">
      {value}
    </span>
  );
}

/** The category's first letter on a small tile — decoration; the name beside it is the label. */
export function CategoryInitial({ name, active = false }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        'grid size-6 shrink-0 place-items-center rounded-md font-display text-xs font-bold',
        active ? 'bg-brand-600 text-white' : 'bg-brand-50 text-brand-700',
      )}
    >
      {name.trim().charAt(0).toUpperCase()}
    </span>
  );
}

/** A rupee amount box for a price filter. */
export function PriceField({ label, name, value, onChange }) {
  const id = useId();
  return (
    <div className="flex min-w-0 flex-1 flex-col gap-1">
      <label htmlFor={id} className="text-xs font-semibold text-ink-soft">
        {label}
      </label>
      <div className="relative">
        <span aria-hidden="true" className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-sm text-muted">
          ₹
        </span>
        <input
          id={id}
          name={name}
          inputMode="decimal"
          value={value}
          onChange={(event) => onChange(event.target.value)}
          className="h-11 w-full rounded-lg border border-border-strong bg-surface pl-7 pr-2.5 text-sm text-ink tabular-nums transition-[border-color,box-shadow] hover:border-ink/30 focus:border-brand-600 focus:outline-none focus:ring-4 focus:ring-brand-600/15"
        />
      </div>
    </div>
  );
}

export function SkeletonList({ rows }) {
  return (
    <div aria-hidden="true" className="flex flex-col gap-2.5 py-1">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-5 w-full" />
      ))}
    </div>
  );
}

/** "Filters", with the number of filters in force when there are any. */
export function FiltersButton({ count, open, onClick }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-expanded={open}
      aria-haspopup="dialog"
      aria-label={count ? `Filters, ${count} active` : 'Filters'}
      className="inline-flex h-10 shrink-0 cursor-pointer items-center gap-2 rounded-lg border border-border-strong bg-surface px-3.5 text-sm font-semibold text-ink transition-colors hover:border-ink/30 hover:bg-surface-muted focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-brand-600"
    >
      <FilterIcon className="size-4" />
      Filters
      {count > 0 && (
        <span
          aria-hidden="true"
          className="grid size-5 place-items-center rounded-full bg-brand-600 text-[0.6875rem] font-bold text-white tabular-nums"
        >
          {count}
        </span>
      )}
    </button>
  );
}

function FilterIcon({ className }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="2"
      strokeLinecap="round"
      className={className}
    >
      <path d="M4 6h16M7 12h10M10 18h4" />
    </svg>
  );
}

/**
 * The filter drawer: a modal panel from the right edge, full width on a phone.
 *
 * It is a form. Its fields edit a DRAFT; nothing reaches the results until
 * "Apply filters" submits it (Enter in a price box does the same). Closing it
 * any other way — the close button, Escape, the backdrop — discards the draft
 * and leaves the applied filters as they were.
 *
 * Focus moves into the panel when it opens, stays inside it while it is open
 * (Tab and Shift+Tab wrap at its ends), and returns to the "Filters" button
 * when it closes. The page behind does not scroll while it is open.
 */
export function FilterDrawer({ onClose, onApply, onClear, canClear, children }) {
  const titleId = useId();
  const panelRef = useRef(null);
  useDialog(panelRef, onClose);

  return (
    <div className="fixed inset-0 z-50 flex justify-end">
      <button
        type="button"
        tabIndex={-1}
        aria-label="Close filters"
        onClick={onClose}
        className="absolute inset-0 cursor-default bg-brand-950/45"
      />
      <form
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        tabIndex={-1}
        onSubmit={(event) => {
          event.preventDefault();
          onApply();
        }}
        className="relative flex h-full w-full flex-col bg-surface shadow-lift focus:outline-none sm:w-[min(26rem,calc(100%-3rem))]"
      >
        <div className="flex items-center justify-between border-b border-border-subtle px-4 py-3 sm:px-5">
          <h2 id={titleId} className="flex items-center gap-2 font-sans text-base font-semibold text-ink">
            <FilterIcon className="size-4 text-muted" />
            Filters
          </h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close filters"
            className="grid size-10 cursor-pointer place-items-center rounded-full text-ink-soft transition-colors hover:bg-surface-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-brand-600"
          >
            <svg aria-hidden="true" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" className="size-5">
              <path d="M6 6l12 12M18 6 6 18" />
            </svg>
          </button>
        </div>

        <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain">{children}</div>

        <div className="flex items-center gap-3 border-t border-border-subtle bg-surface px-4 pt-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] sm:px-5">
          <Button type="button" variant="ghost" onClick={onClear} disabled={!canClear}>
            Clear all
          </Button>
          <Button type="submit" className="flex-1">
            Apply filters
          </Button>
        </div>
      </form>
    </div>
  );
}
