import { RouterProvider } from 'react-router-dom';
import { Providers } from '@/app/providers';
import { router } from '@/app/router';

/**
 * Root component: providers wrapped around the router, nothing else.
 * Page content lives in @/pages, layout in @/components/layout.
 */
export function App() {
  return (
    <Providers>
      <RouterProvider router={router} />
    </Providers>
  );
}

export default App;
