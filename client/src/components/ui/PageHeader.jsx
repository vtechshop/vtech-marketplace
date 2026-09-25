import { cn } from '@/lib/cn';

/**
 * The top of a page: what this screen is, and what you can do from it.
 *
 * WHY THIS EXISTS
 * ---------------
 * Forty-six files carried the same three lines — an `<h1 className="text-2xl
 * font-semibold text-ink">` and a muted paragraph under it — and a handful
 * carried something slightly different instead. Nobody chose those differences;
 * they are what happens when a pattern lives in the clipboard rather than in a
 * component. One page ended up with `text-xl`, another lost the subtitle, a
 * third put its action button somewhere the others did not.
 *
 * The markup here is deliberately the SAME markup those pages already rendered,
 * so adopting it changes nothing on screen — it just stops the next page from
 * being a fifty-first variation.
 *
 * ACTIONS WRAP, THEY DO NOT SHRINK
 * --------------------------------
 * `actions` sits on the same row as the title on a wide screen and drops below
 * it on a narrow one. A header that keeps its button on the title's row at
 * 320px either squeezes the heading to two characters a line or pushes the page
 * sideways, and this project does not hide horizontal overflow.
 */
export function PageHeader({ title, description, actions, eyebrow, className, children, id }) {
  return (
    <header
      className={cn(
        'flex flex-col gap-4 pb-1 sm:flex-row sm:items-end sm:justify-between',
        className,
      )}
    >
      <div className="min-w-0">
        {/*
          `eyebrow` is how the wholesale side says which side it is on.
          Procurement screens share this application's components, its colours
          and its spacing — deliberately, because a buyer who also shops retail
          should not have to learn a second interface. What they do need is to
          know at a glance whether the prices in front of them are retail or
          trade, and one small label above the title carries that without
          inventing a parallel design language to carry it.
        */}
        {eyebrow && (
          <p className="mb-1.5 text-xs font-semibold uppercase tracking-[0.08em] text-brand-700">
            {eyebrow}
          </p>
        )}
        <h1
          id={id}
          className="text-[1.75rem] font-semibold leading-tight tracking-tight text-ink sm:text-[2rem]"
        >
          {title}
        </h1>
        {description && (
          <p className="mt-2 max-w-2xl text-[0.9375rem] leading-relaxed text-muted">{description}</p>
        )}
        {children}
      </div>

      {actions && <div className="flex shrink-0 flex-wrap items-center gap-2">{actions}</div>}
    </header>
  );
}

export default PageHeader;
