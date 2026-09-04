import { defineConfig, loadEnv } from 'vite';
import react from '@vitejs/plugin-react';
import tailwindcss from '@tailwindcss/vite';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.dirname(fileURLToPath(import.meta.url));

// https://vite.dev/config/
export default defineConfig(({ mode }) => {
  const env = loadEnv(mode, process.cwd(), '');
  const apiTarget = env.VITE_DEV_API_PROXY || 'http://localhost:5000';

  return {
    plugins: [react(), tailwindcss()],

    resolve: {
      // Absolute imports: `import Button from '@/components/ui/Button'`.
      // Keeps import paths stable when files move between folders.
      alias: {
        '@': path.resolve(rootDir, 'src'),
      },
    },

    server: {
      port: 5173,
      strictPort: true,
      /**
       * Dev proxy: the browser calls /api/... on the Vite origin and Vite
       * forwards it to the Express server.
       *
       * This is why the frontend never needs a base URL in development, and
       * more importantly it makes the refresh-token cookie same-origin
       * locally, so no SameSite=None workaround is needed just to develop.
       * In production VITE_API_URL points at Render and this proxy is unused.
       */
      proxy: {
        '/api': {
          target: apiTarget,
          changeOrigin: true,
          secure: false,
        },
      },
    },

    preview: {
      port: 4173,
    },

    build: {
      outDir: 'dist',
      sourcemap: mode !== 'production',
      rollupOptions: {
        output: {
          // Split vendor code so a change to app code does not invalidate the
          // whole cached bundle for returning users.
          // Vite 8 bundles with Rolldown, so this is `codeSplitting`, not the
          // Rollup-era `manualChunks` object.
          codeSplitting: {
            groups: [
              { name: 'react', test: /[\\/]node_modules[\\/](react|react-dom|react-router)/ },
              { name: 'query', test: /[\\/]node_modules[\\/]@tanstack[\\/]/ },
            ],
          },
        },
      },
    },
  };
});
