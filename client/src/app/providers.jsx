import { useState } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AuthProvider } from '@/features/auth/AuthProvider';
import { ErrorBoundary } from '@/components/feedback/ErrorBoundary';

/**
 * Every app-wide provider, composed in one place.
 *
 * Order matters: ErrorBoundary is outermost so it catches failures thrown from
 * inside any provider, and AuthProvider sits inside QueryClientProvider so
 * auth-aware queries can be written later without reshuffling this tree.
 */

function createQueryClient() {
  return new QueryClient({
    defaultOptions: {
      queries: {
        // Marketplace data (prices, stock) goes stale quickly, but not instantly.
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        refetchOnWindowFocus: false,
        // A 401 is already handled by the axios interceptor's refresh-and-retry,
        // and a 403/404 will never succeed on retry. Only retry once, and only
        // for the errors where retrying is meaningful.
        retry: (failureCount, error) => {
          if ([400, 401, 403, 404, 422].includes(error?.status)) return false;
          return failureCount < 2;
        },
      },
      mutations: { retry: false },
    },
  });
}

export function Providers({ children }) {
  // Created in state, not at module scope, so the client is not shared across
  // renders in tests and is created exactly once per app instance.
  const [queryClient] = useState(createQueryClient);

  return (
    <ErrorBoundary>
      <QueryClientProvider client={queryClient}>
        <AuthProvider>{children}</AuthProvider>
      </QueryClientProvider>
    </ErrorBoundary>
  );
}

export default Providers;
