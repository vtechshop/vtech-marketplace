import { api, ApiError } from '../src/api/client';

/**
 * ==========================================================================
 *  THE STOREFRONT'S API HOST  (incident 2026-12-01)
 * ==========================================================================
 *
 * The staging APK opened, then showed "Could not load the storefront. That
 * request could not be completed." while the website loaded the same catalogue.
 *
 * Cause: the APK was built against https://vtech-marketplace.onrender.com.
 * That Render service was retired and replaced by
 * https://vtech-marketplace-api-led.onrender.com, and the website was rebuilt
 * against the new host. Render now answers the old hostname at its edge with
 * `404 text/plain "Not Found"` (`x-render-routing: no-server`) — no JSON, no
 * application behind it. The API client turns a non-JSON 4xx into exactly that
 * generic sentence.
 *
 * The URL is compiled into the app, so nothing at runtime could recover: the
 * fix is the build configuration, and these specs pin both halves.
 *
 * 2026-12-21: the same thing happened again when Render was deleted and the
 * API moved to Hostinger at https://api.khirana.in. Play build 1.0.4 (code 5)
 * is the first one built against it.
 */

/** What Render's edge sends for a hostname with no service behind it. */
const renderNoServer = () => ({
  ok: false,
  status: 404,
  json: async () => {
    throw new SyntaxError('Unexpected token N in JSON at position 0');
  },
});

describe('a retired API host', () => {
  it('is reported as "That request could not be completed." — the message the APK showed', async () => {
    global.fetch = jest.fn().mockResolvedValue(renderNoServer());

    let caught: unknown;
    try {
      await api.get('/catalog/home');
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApiError);
    expect((caught as ApiError).status).toBe(404);
    expect((caught as ApiError).message).toBe('That request could not be completed.');
  });
});

describe('the preview (staging) build points at the live API', () => {
  // eas.json is the build configuration the staging APK is compiled from.
  const easJson = require('../eas.json') as {
    build: { preview: { env: Record<string, string> } };
  };
  const url = easJson.build.preview.env.EXPO_PUBLIC_API_URL;

  // 2026-12-21: Render and Vercel were deleted; the API moved to Hostinger.
  it('is the Hostinger API, not either deleted Render service', () => {
    expect(url).toBe('https://api.khirana.in');
    expect(url).not.toMatch(/onrender\.com/);
  });

  it('is a bare HTTPS origin — the client appends /api/v1 itself', () => {
    const parsed = new URL(url);
    expect(parsed.protocol).toBe('https:');
    expect(parsed.pathname).toBe('/');
    // The whole value is the origin: no trailing slash, no /api path.
    expect(url).toBe(parsed.origin);
  });
});
