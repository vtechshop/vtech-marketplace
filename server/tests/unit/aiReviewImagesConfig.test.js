import { describe, it, expect } from 'vitest';
import env from '../../src/config/env.js';
import { inspectConfiguration } from '../../src/config/productionSafety.js';
import { mockProvider, geminiProvider } from '../../src/services/aiReview/providers.js';

/**
 * ==========================================================================
 *  PRODUCT AI REVIEW — Phase 3 configuration
 * ==========================================================================
 *
 * Image review is off unless asked for; switched on without what it needs, it
 * is refused at boot instead of quietly reviewing nothing.
 */

const relevant = (config) =>
  inspectConfiguration(config).fatal.filter((message) => /AI_REVIEW_IMAGE|AI_REVIEW_IMAGES/.test(message));

const production = {
  NODE_ENV: 'production',
  CORS_ORIGINS: ['https://shop.example.com'],
  COOKIE_SECURE: true,
  MONGODB_URI: 'mongodb+srv://user:pass@cluster0.abcde.mongodb.net/',
  JWT_ACCESS_SECRET: 'access-secret-that-is-at-least-32-characters',
  JWT_REFRESH_SECRET: 'refresh-secret-that-is-at-least-32-characters',
  GEMINI_API_KEY: 'a-gemini-key-of-some-length',
};

describe('Phase 3 defaults', () => {
  it('image review is off, with a 30 second image timeout, a 1000-request daily ceiling and at most 4 images', () => {
    expect(env.AI_REVIEW_IMAGES).toBe('off');
    expect(env.aiReviewImagesEnabled).toBe(false);
    expect(env.AI_REVIEW_IMAGE_TIMEOUT_MS).toBe(30_000);
    expect(env.AI_REVIEW_DAILY_REQUEST_LIMIT).toBe(1_000);
    expect(env.AI_REVIEW_MAX_IMAGES).toBe(4);
    expect(env.AI_REVIEW_IMAGE_SIGNED_URLS).toBe(false);
    // The Phase 2 settings are unchanged.
    expect(env.AI_REVIEW_PROVIDER).toBe('off');
    expect(env.AI_REVIEW_TIMEOUT_MS).toBe(20_000);
    expect(env.AI_REVIEW_DAILY_LIMIT).toBe(500);
    expect(env.AI_REVIEW_PER_SELLER_DAILY_LIMIT).toBe(50);
  });

  it('the mock reviewer makes no request, so it is not metered; Gemini is', () => {
    expect(mockProvider.metered).toBe(false);
    expect(geminiProvider.metered).not.toBe(false);
  });
});

describe('Phase 3 boot checks', () => {
  it('images on needs the Cloudinary cloud name — in every environment', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      const messages = relevant({ ...production, NODE_ENV, AI_REVIEW_PROVIDER: 'gemini', AI_REVIEW_IMAGES: 'on' });
      expect(messages.join(' ')).toMatch(/AI_REVIEW_IMAGES=on requires CLOUDINARY_CLOUD_NAME/);
    }
    expect(
      relevant({ ...production, AI_REVIEW_PROVIDER: 'gemini', AI_REVIEW_IMAGES: 'on', CLOUDINARY_CLOUD_NAME: 'cloud' }),
    ).toEqual([]);
  });

  it('signed image URLs need the key and secret to sign with', () => {
    const base = { ...production, AI_REVIEW_PROVIDER: 'gemini', AI_REVIEW_IMAGES: 'on', CLOUDINARY_CLOUD_NAME: 'cloud', AI_REVIEW_IMAGE_SIGNED_URLS: true };
    expect(relevant(base).join(' ')).toMatch(/AI_REVIEW_IMAGE_SIGNED_URLS=true requires CLOUDINARY_API_KEY and CLOUDINARY_API_SECRET/);
    expect(relevant({ ...base, CLOUDINARY_API_KEY: 'k', CLOUDINARY_API_SECRET: 's' })).toEqual([]);
  });

  it('in production, images go only to the real reviewer', () => {
    const on = { ...production, AI_REVIEW_IMAGES: 'on', CLOUDINARY_CLOUD_NAME: 'cloud' };
    expect(relevant({ ...on, AI_REVIEW_PROVIDER: 'off' }).join(' ')).toMatch(/requires AI_REVIEW_PROVIDER=gemini in production/);
    expect(relevant({ ...on, AI_REVIEW_PROVIDER: 'gemini' })).toEqual([]);
    // Outside production the mock may be used with images, for development.
    expect(relevant({ ...on, NODE_ENV: 'development', AI_REVIEW_PROVIDER: 'mock' })).toEqual([]);
  });

  it('images off is always acceptable, whatever else is set', () => {
    expect(relevant({ ...production, AI_REVIEW_IMAGES: 'off', AI_REVIEW_PROVIDER: 'gemini' })).toEqual([]);
    expect(relevant({ ...production })).toEqual([]);
  });
});
