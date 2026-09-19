import { cn } from '@/lib/cn';

/** Consistent page gutter and max width. Every page body goes through this. */
export function Container({ size = 'default', className, children }) {
  /**
   * `form` is for a single-column form with real content in it. `narrow` suits a
   * sign-in-sized card; a procurement form with line items and a three-field
   * delivery row squeezed into it left each field ~115px wide and wrapped a one-
   * line hint over three, with most of a laptop screen empty either side.
   *
   * A named size rather than a `className="max-w-2xl"` override, because `cn`
   * only joins strings: the override would sit beside `max-w-md` and whichever
   * the stylesheet happened to emit last would win.
   */
  const widths = {
    narrow: 'max-w-md',
    form: 'max-w-2xl',
    default: 'max-w-7xl',
    wide: 'max-w-[90rem]',
  };

  return (
    <div className={cn('mx-auto w-full px-4 sm:px-6 lg:px-8', widths[size], className)}>{children}</div>
  );
}

export default Container;
