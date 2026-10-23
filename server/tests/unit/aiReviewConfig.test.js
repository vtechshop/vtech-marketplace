import { describe, it, expect, vi } from 'vitest';
import env from '../../src/config/env.js';
import { inspectConfiguration } from '../../src/config/productionSafety.js';
import { isSecretKey } from '../../src/observability/redact.js';
import { mockProvider, geminiProvider, providerFor } from '../../src/services/aiReview/providers.js';

/**
 * ==========================================================================
 *  SELLER PRODUCT AI REVIEW — configuration
 * ==========================================================================
 *
 * Off unless asked for; Gemini refused without its key, in every environment;
 * the mock refused in production; the key never logged. And in Phase 1 no
 * provider makes a network request at all.
 */

const aiFatal = (config) => inspectConfiguration(config).fatal.filter((message) => /AI_REVIEW_PROVIDER/.test(message));

const production = {
  NODE_ENV: 'production',
  CORS_ORIGINS: ['https://shop.example.com'],
  COOKIE_SECURE: true,
  MONGODB_URI: 'mongodb+srv://user:pass@cluster0.abcde.mongodb.net/',
  JWT_ACCESS_SECRET: 'access-secret-that-is-at-least-32-characters',
  JWT_REFRESH_SECRET: 'refresh-secret-that-is-at-least-32-characters',
};

describe('AI review configuration', () => {
  it('is off by default: nothing is queued and nothing is live', () => {
    expect(env.AI_REVIEW_PROVIDER).toBe('off');
    expect(env.aiReviewEnabled).toBe(false);
    expect(env.aiReviewLive).toBe(false);
    expect(env.GEMINI_API_KEY).toBeUndefined();
  });

  it('the default model is gemini-3.6-flash', () => {
    expect(env.GEMINI_MODEL).toBe('gemini-3.6-flash');
  });

  it('an explicit GEMINI_MODEL still overrides the default', async () => {
    vi.stubEnv('GEMINI_MODEL', 'gemini-3.5-flash-lite');
    vi.resetModules();
    try {
      const { default: configured } = await import('../../src/config/env.js');
      expect(configured.GEMINI_MODEL).toBe('gemini-3.5-flash-lite');
    } finally {
      vi.unstubAllEnvs();
      vi.resetModules();
    }
  });

  it('refuses Gemini without its key — in development as well as production', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      const config = { ...production, NODE_ENV, AI_REVIEW_PROVIDER: 'gemini' };
      expect(aiFatal(config).join(' ')).toMatch(/AI_REVIEW_PROVIDER=gemini requires GEMINI_API_KEY/);
    }
    expect(aiFatal({ ...production, AI_REVIEW_PROVIDER: 'gemini', GEMINI_API_KEY: 'a-gemini-key-of-some-length' })).toEqual([]);
  });

  it('refuses the mock reviewer in production, and allows it elsewhere', () => {
    expect(aiFatal({ ...production, AI_REVIEW_PROVIDER: 'mock' }).join(' ')).toMatch(/mock is not allowed in production/);
    expect(aiFatal({ ...production, NODE_ENV: 'development', AI_REVIEW_PROVIDER: 'mock' })).toEqual([]);
  });

  it('off is always acceptable', () => {
    expect(aiFatal({ ...production, AI_REVIEW_PROVIDER: 'off' })).toEqual([]);
    expect(aiFatal({ ...production })).toEqual([]);
  });

  it('the key is a secret to every log line and audit entry', () => {
    expect(isSecretKey('GEMINI_API_KEY')).toBe(true);
  });
});

describe('AI review providers', () => {
  const input = { name: 'Kettle', description: 'A kettle', features: [], specifications: [], imageIds: ['a', 'b', 'c'], maxImages: 2 };

  it('the mock is deterministic, structured and offline', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    const first = await mockProvider.review(input);
    const second = await mockProvider.review(input);
    expect(first).toEqual(second);
    expect(first).toMatchObject({ ok: true, imagesReviewed: 2, imagesSkipped: 1, result: { recommendation: 'APPROVE', confidence: 0.9 } });
    expect((await mockProvider.review({ ...input, imageIds: [] })).result.recommendation).toBe('REVIEW');
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('Gemini without a key makes no request and reports itself unavailable', async () => {
    const fetch = vi.spyOn(globalThis, 'fetch');
    expect(await geminiProvider.review(input)).toEqual({ ok: false, code: 'PROVIDER_NOT_AVAILABLE', retryable: false });
    expect(fetch).not.toHaveBeenCalled();
    fetch.mockRestore();
  });

  it('off has no provider at all', () => {
    expect(providerFor('off')).toBeNull();
    expect(providerFor('mock')).toBe(mockProvider);
    expect(providerFor('gemini')).toBe(geminiProvider);
  });
});
