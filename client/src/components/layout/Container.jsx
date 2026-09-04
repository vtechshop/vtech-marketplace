import { cn } from '@/lib/cn';

/** Consistent page gutter and max width. Every page body goes through this. */
export function Container({ size = 'default', className, children }) {
  const widths = {
    narrow: 'max-w-md',
    default: 'max-w-6xl',
    wide: 'max-w-7xl',
  };

  return <div className={cn('mx-auto w-full px-4', widths[size], className)}>{children}</div>;
}

export default Container;
