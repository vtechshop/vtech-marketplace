import { cn } from '@/lib/cn';

const STEPS = ['Cart', 'Details', 'Payment'];

/**
 * Where the buyer is in the purchase: cart, then details, then payment.
 *
 * A picture of the existing flow, not a control. Nothing here is a link or a
 * button, so it cannot skip a step or send anyone backwards; each page still
 * moves on only through its own action (Proceed to checkout, Place order).
 *
 * Kept OUT of the page's `<header>`: the payment page's status badge is the
 * first pill in that header, and these markers must not be mistaken for it.
 */
export function CheckoutSteps({ current, className }) {
  return (
    <ol
      aria-label="Checkout progress"
      className={cn('flex flex-wrap items-center gap-x-2 gap-y-1 text-sm', className)}
    >
      {STEPS.map((label, index) => {
        const done = index < current;
        const here = index === current;

        return (
          <li
            key={label}
            aria-current={here ? 'step' : undefined}
            className="flex items-center gap-2"
          >
            <span
              className={cn(
                'grid size-6 shrink-0 place-items-center rounded-full text-xs font-bold tabular-nums',
                done && 'bg-brand-600 text-white',
                here && 'bg-ink text-surface',
                !done && !here && 'bg-surface-sunken text-muted',
              )}
            >
              {done ? (
                <svg
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  strokeLinecap="round"
                  strokeLinejoin="round"
                  className="size-3.5"
                >
                  <title>Done</title>
                  <path d="m5 12.5 4.5 4.5L19 7.5" />
                </svg>
              ) : (
                index + 1
              )}
            </span>
            <span className={here ? 'font-semibold text-ink' : 'text-muted'}>{label}</span>
            {index < STEPS.length - 1 && (
              <span aria-hidden="true" className="mx-1 h-px w-5 bg-border-strong sm:w-10" />
            )}
          </li>
        );
      })}
    </ol>
  );
}

export default CheckoutSteps;
