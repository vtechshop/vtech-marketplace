import { describe, it, expect } from 'vitest';
import { categoryNameWords, isSameCategoryName } from '../../src/services/category.service.js';

/**
 * ==========================================================================
 *  WHEN A SELLER'S NEW CATEGORY IS ONE THE TREE ALREADY HAS
 * ==========================================================================
 *
 * A seller may not add a category under another spelling of one that exists.
 * Case, spacing, punctuation, "&"/"and", singular/plural and word order never
 * make a new category; nor does a single slip of typing in a long word. A
 * short word has to match exactly, so two real categories one letter apart
 * ("Seeds", "Feeds") both stay possible.
 */

describe('the same category, written differently', () => {
  it.each([
    ['Mobile', 'Mobiles'],
    ['Mobile Accessories', 'accessories - mobile'],
    ['Hand Tools', 'Hand-Tool'],
    ['Fruits & Vegetables', 'Fruit and Vegetables'],
    ['Glasses', 'Glass'],
    ['Boxes', 'Box'],
    ['Shoes', 'Shoe'],
    ['Tomato', 'Tomatoes'],
    ['  POWER   tools ', 'Power Tools'],
    ['சர்க்கரை', 'சர்க்கரை'],
  ])('“%s” is “%s”', (a, b) => {
    expect(isSameCategoryName(a, b)).toBe(true);
    expect(isSameCategoryName(b, a)).toBe(true);
  });

  it.each([
    ['Moblie', 'Mobile'],
    ['Fertilizer', 'Fertiliser'],
    ['Organic Fertilizers', 'Organic Fertiliser'],
    ['Electornics', 'Electronics'],
  ])('a slip of typing in a long word: “%s” is “%s”', (a, b) => {
    expect(isSameCategoryName(a, b)).toBe(true);
  });
});

describe('different categories stay different', () => {
  it.each([
    ['Seeds', 'Feeds'],
    ['Cow Feed', 'Cow Seed'],
    ['Paddy Seeds', 'Paddy Feeds'],
    ['Rice', 'Mice'],
    ['Pens', 'Pans'],
    ['Sugar', 'Suger'],
    ['Power Tools', 'Power Tool Accessories'],
    ['General Goods mu3saddb', 'General Goods'],
    ['Tractor Parts 2024', 'Tractor Parts 2025'],
    ['Hand Tools 17335800001234', 'Hand Tools 17335800001243'],
  ])('“%s” is not “%s”', (a, b) => {
    expect(isSameCategoryName(a, b)).toBe(false);
  });

  it('a name with no words is never the same as anything', () => {
    expect(isSameCategoryName('---', '---')).toBe(false);
  });
});

describe('a name reduced to its words', () => {
  it('drops filler, makes words singular and sorts them', () => {
    expect(categoryNameWords('The Accessories for Mobiles & Tablets')).toEqual(['accessory', 'mobile', 'tablet']);
  });
});
