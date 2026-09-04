/**
 * The only place in the frontend that reads `import.meta.env`.
 *
 * Same reasoning as the backend's config/env.js: one inventory of what the app
 * needs, one place to add a default, and a loud failure at build time rather
 * than an `undefined` inside a fetch URL at runtime.
 *
 * Everything here ships to the browser. Never put a secret in a VITE_ variable.
 */

const env = Object.freeze({
  // Empty in development: requests go to /api and the Vite dev proxy forwards
  // them, which keeps the refresh cookie same-origin locally.
  API_URL: import.meta.env.VITE_API_URL ?? '',
  API_PREFIX: import.meta.env.VITE_API_PREFIX ?? '/api/v1',
  APP_NAME: import.meta.env.VITE_APP_NAME ?? 'Marketplace',
  MODE: import.meta.env.MODE,
  isProduction: import.meta.env.PROD,
  isDevelopment: import.meta.env.DEV,
});

if (env.isProduction && !env.API_URL) {
  // A production build with no API URL would silently call the Vercel origin,
  // which serves the frontend and knows nothing about /api.
  console.error(
    'VITE_API_URL is not set. The production build will send API requests to its own origin and every call will 404.',
  );
}

/** Full base URL for API calls, e.g. https://api.example.com/api/v1 */
export const API_BASE_URL = `${env.API_URL}${env.API_PREFIX}`;

export default env;
