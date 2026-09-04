import { cn } from '@/lib/cn';

/** Surface container. Composed via Card.Header / Card.Body / Card.Footer. */
export function Card({ className, children, ...props }) {
  return (
    <div
      className={cn(
        'rounded-card border border-border-subtle bg-surface shadow-sm',
        className,
      )}
      {...props}
    >
      {children}
    </div>
  );
}

Card.Header = function CardHeader({ title, description, action, className, children }) {
  return (
    <div className={cn('flex items-start justify-between gap-4 border-b border-border-subtle px-5 py-4', className)}>
      <div className="min-w-0">
        {title && <h2 className="text-base font-semibold text-ink">{title}</h2>}
        {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
        {children}
      </div>
      {action}
    </div>
  );
};

Card.Body = function CardBody({ className, children }) {
  return <div className={cn('px-5 py-4', className)}>{children}</div>;
};

Card.Footer = function CardFooter({ className, children }) {
  return (
    <div className={cn('border-t border-border-subtle bg-surface-muted px-5 py-3', className)}>
      {children}
    </div>
  );
};

export default Card;
