import { Spinner } from '@/components/ui/Spinner';

/** Full-height loading state, used as the Suspense fallback for lazy routes. */
export function PageLoader({ label = 'Loading…' }) {
  return (
    <div
      role="status"
      aria-live="polite"
      className="flex min-h-[60vh] flex-col items-center justify-center gap-3 text-muted"
    >
      <Spinner size="lg" className="text-brand-600" />
      <p className="text-sm">{label}</p>
    </div>
  );
}

export default PageLoader;
