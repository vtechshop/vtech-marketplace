import { cn } from '@/lib/cn';

/** Surface container. Composed via Card.Header / Card.Body / Card.Footer. */
export function Card({ className, children, ...props }) {
  return (
    <div
      className={cn(
        'rounded-card border border-border-subtle bg-surface shadow-soft',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

/**
 * `as` exists for the pages whose card IS the page.
 *
 * A card heading is an `<h2>` because a card is normally a section of a page
 * that already has its own `<h1>`. Sign-in and registration are the exception:
 * the card is the whole screen, so rendering `<h2>` left those pages with no
 * `<h1>` at all, and a reader navigating by headings arrived at a document that
 * never says what it is. The level is a prop rather than a guess, because only
 * the page knows which it is.
 */
Card.Header = function CardHeader({ title, description, action, className, children, as: Heading = 'h2' }) {
  return (
    <div
      className={cn(
        'flex items-start justify-between gap-4 border-b border-border-subtle px-5 py-4 sm:px-6',
        className,
      )}
    >
      <div className="min-w-0">
        {title && (
          <Heading className="text-[1.0625rem] font-semibold leading-snug text-ink">{title}</Heading>
        )}
        {description && <p className="mt-1 text-sm text-muted">{description}</p>}
        {children}
      </div>
      {action}
    </div>
  );
};

Card.Body = function CardBody({ className, children }) {
  return <div className={cn('px-5 py-5 sm:px-6', className)}>{children}</div>;
};

Card.Footer = function CardFooter({ className, children }) {
  return (
    <div
      className={cn(
        'rounded-b-card border-t border-border-subtle bg-surface-muted px-5 py-3.5 sm:px-6',
        className,
      )}
    >
      {children}
    </div>
  );
};

export default Card;
