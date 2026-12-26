import { describe, it, expect } from 'vitest';
import {
  HANDLE_MAX,
  firstFree,
  handleBase,
  isHandle,
  numberedHandle,
  toHandle,
} from '../../src/services/productHandle.js';

/** SaaS S4b: product handles, the pure rules. */

describe('toHandle', () => {
  it('lowercases, drops accents, joins words with single hyphens', () => {
    expect(toHandle('  Fresh Tomato (1 kg) ')).toBe('fresh-tomato-1-kg');
    expect(toHandle('Café — Délice!!')).toBe('cafe-delice');
    expect(toHandle('a--b__c')).toBe('a-b-c');
  });

  it('stays within the limit and never ends with a hyphen', () => {
    const handle = toHandle(`${'word '.repeat(40)}`);
    expect(handle.length).toBeLessThanOrEqual(HANDLE_MAX);
    expect(handle.endsWith('-')).toBe(false);
    expect(isHandle(handle)).toBe(true);
  });

  it('returns empty for text with nothing usable', () => {
    expect(toHandle('தக்காளி')).toBe('');
    expect(toHandle(null)).toBe('');
  });
});

describe('handleBase', () => {
  it('prefers the product slug, then the name, then "product"', () => {
    expect(handleBase({ slug: 'fresh-tomato', name: 'Something Else' })).toBe('fresh-tomato');
    expect(handleBase({ slug: null, name: 'Green Chilli' })).toBe('green-chilli');
    expect(handleBase({ slug: '', name: 'தக்காளி' })).toBe('product');
  });
});

describe('numberedHandle and firstFree', () => {
  it('numbers within the limit', () => {
    expect(numberedHandle('fresh-tomato', 2)).toBe('fresh-tomato-2');
    const long = numberedHandle('a'.repeat(HANDLE_MAX), 12);
    expect(long.length).toBe(HANDLE_MAX);
    expect(long.endsWith('-12')).toBe(true);
  });

  it('takes the first free handle and remembers it', () => {
    const taken = new Set(['fresh-tomato', 'fresh-tomato-2']);
    expect(firstFree('fresh-tomato', taken)).toBe('fresh-tomato-3');
    expect(firstFree('fresh-tomato', taken)).toBe('fresh-tomato-4');
    expect(firstFree('onion', taken)).toBe('onion');
    expect(taken.has('onion')).toBe(true);
  });
});

describe('isHandle', () => {
  it.each([
    ['fresh-tomato', true],
    ['a', true],
    ['Fresh', false],
    ['-a', false],
    ['a--b', false],
    ['a_b', false],
    ['a'.repeat(HANDLE_MAX + 1), false],
    [null, false],
  ])('%j -> %s', (value, expected) => {
    expect(isHandle(value)).toBe(expected);
  });
});
