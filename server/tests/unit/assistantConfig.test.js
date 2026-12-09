import { describe, it, expect } from 'vitest';
import env from '../../src/config/env.js';
import { inspectConfiguration } from '../../src/config/productionSafety.js';
import { assistantProviderFor, mockLookupFor, parseTurn } from '../../src/services/assistant/providers.js';
import { TOPIC, topicFromWords, catalogueWords } from '../../src/services/assistant/topicGate.js';

/**
 * ==========================================================================
 *  "ASK AI" — configuration and the model's answers
 * ==========================================================================
 *
 * Off unless switched on; Gemini refused without its key, in every
 * environment; the offline stand-in refused in production. And a model turn is
 * read strictly: lookups, a reply, or a refusal — never a guess.
 */

const fatal = (config) => inspectConfiguration(config).fatal.filter((message) => /AI_ASSISTANT_PROVIDER/.test(message));

const production = {
  NODE_ENV: 'production',
  CORS_ORIGINS: ['https://shop.example.com'],
  COOKIE_SECURE: true,
  MONGODB_URI: 'mongodb+srv://user:pass@cluster0.abcde.mongodb.net/',
  JWT_ACCESS_SECRET: 'access-secret-that-is-at-least-32-characters',
  JWT_REFRESH_SECRET: 'refresh-secret-that-is-at-least-32-characters',
};

describe('Ask AI configuration', () => {
  it('is off by default, with 30 questions a day once switched on', () => {
    expect(env.AI_ASSISTANT_PROVIDER).toBe('off');
    expect(env.aiAssistantEnabled).toBe(false);
    expect(env.AI_ASSISTANT_DAILY_LIMIT).toBe(30);
    expect(assistantProviderFor('off')).toBeNull();
  });

  it('refuses Gemini without its key — in development as well as production', () => {
    for (const NODE_ENV of ['development', 'test', 'production']) {
      const config = { ...production, NODE_ENV, AI_ASSISTANT_PROVIDER: 'gemini' };
      expect(fatal(config).join(' ')).toMatch(/AI_ASSISTANT_PROVIDER=gemini requires GEMINI_API_KEY/);
    }
    expect(fatal({ ...production, AI_ASSISTANT_PROVIDER: 'gemini', GEMINI_API_KEY: 'a-gemini-key-of-some-length' })).toEqual([]);
  });

  it('refuses the offline stand-in in production, and allows it elsewhere', () => {
    expect(fatal({ ...production, AI_ASSISTANT_PROVIDER: 'mock' }).join(' ')).toMatch(/mock is not allowed in production/);
    expect(fatal({ ...production, NODE_ENV: 'development', AI_ASSISTANT_PROVIDER: 'mock' })).toEqual([]);
    expect(fatal({ ...production, AI_ASSISTANT_PROVIDER: 'off' })).toEqual([]);
  });
});

describe('reading a model turn', () => {
  const turn = (parts, extra = {}) => ({ candidates: [{ content: { role: 'model', parts }, finishReason: 'STOP', ...extra }] });

  it('reads lookups, with their ids and arguments', () => {
    const parsed = parseTurn(turn([{ functionCall: { id: 'c1', name: 'search_products', args: { query: 'oil' } } }]));
    expect(parsed).toEqual(
      expect.objectContaining({ ok: true, text: '', calls: [{ id: 'c1', name: 'search_products', args: { query: 'oil' } }] }),
    );
  });

  it('reads the reply, leaving out the model’s own thoughts', () => {
    const parsed = parseTurn(turn([{ text: 'thinking…', thought: true }, { text: 'Here you go.' }]));
    expect(parsed.ok).toBe(true);
    expect(parsed.text).toBe('Here you go.');
  });

  it('a blocked or empty answer is a refusal, not a reply', () => {
    expect(parseTurn({ promptFeedback: { blockReason: 'SAFETY' } }).ok).toBe(false);
    expect(parseTurn(turn([{ text: 'x' }], { finishReason: 'SAFETY' })).ok).toBe(false);
    expect(parseTurn(turn([])).ok).toBe(false);
    expect(parseTurn({}).ok).toBe(false);
    expect(parseTurn(null).ok).toBe(false);
  });
});

describe('the offline stand-in', () => {
  it('chooses its lookup from plain words', () => {
    expect(mockLookupFor('status of ORD-ABC123-FF00AA please').name).toBe('get_my_order');
    expect(mockLookupFor('where is my order').name).toBe('list_my_orders');
    expect(mockLookupFor('how do refunds work')).toEqual({ name: 'read_policy', args: { policy: 'refund' } });
    expect(mockLookupFor('delivery charges?')).toEqual({ name: 'read_policy', args: { policy: 'shipping' } });
    expect(mockLookupFor('which categories')).toEqual({ name: 'list_categories', args: {} });
    expect(mockLookupFor('mixer grinder').name).toBe('search_products');
    expect(mockLookupFor('Show me today’s best deals')).toEqual({ name: 'list_products', args: { list: 'top_deals' } });
    expect(mockLookupFor('any new arrivals?')).toEqual({ name: 'list_products', args: { list: 'new_arrivals' } });
    expect(mockLookupFor('details of Mixer Grinder 750W')).toEqual({
      name: 'get_product_details',
      args: { name: 'Mixer Grinder 750W' },
    });
  });
});

describe('is it a shopping question — from the words alone', () => {
  it('knows a greeting', () => {
    for (const text of ['hi', 'Hii da', 'Good morning!', 'thank you', 'நன்றி', '🙏', 'ok mapla']) {
      expect(topicFromWords(text), text).toBe(TOPIC.GREETING);
    }
  });

  it('knows shopping words — English, Tamil, Tamil in English letters, an order number', () => {
    for (const text of [
      'Where is my latest order?',
      'How do refunds work?',
      'What are the delivery charges?',
      'Show me today’s best deals',
      'chapathi machine evlo?',
      'intha porul kidaikuma',
      'விலை என்ன?',
      'is cod available',
      'status of ORD-ABC123-FF00AA',
      'anything under ₹500',
    ]) {
      expect(topicFromWords(text), text).toBe(TOPIC.SHOPPING);
    }
  });

  it('leaves everything else to the catalogue — and "code" is not "cod"', () => {
    for (const text of ['who is the prime minister', 'write python code', 'tell me a joke', 'Saffron']) {
      expect(topicFromWords(text), text).toBeNull();
    }
  });

  it('lets a short follow-up through only once the conversation is under way', () => {
    expect(topicFromWords('and the second one?', { underWay: true })).toBe(TOPIC.FOLLOW_UP);
    expect(topicFromWords('athu nalla irukuma?', { underWay: true })).toBe(TOPIC.FOLLOW_UP);
    expect(topicFromWords('and the second one?')).toBeNull();
    // Short, but pointing at nothing: judged on its own words.
    expect(topicFromWords('hi, write a poem', { underWay: true })).toBeNull();
    expect(topicFromWords('who is the prime minister', { underWay: true })).toBeNull();
    const long = 'please tell me everything about the history of the world in great detail right now';
    expect(topicFromWords(long, { underWay: true })).toBeNull();
  });

  it('looks up only the words that say something', () => {
    expect(catalogueWords('Do you have dough kneader please?')).toEqual(['dough', 'kneader']);
    expect(catalogueWords('hi da')).toEqual([]);
  });
});
