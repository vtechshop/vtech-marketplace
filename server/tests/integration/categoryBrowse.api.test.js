import { describe, it, expect } from 'vitest';
import { api } from '../helpers/api.js';
import { makeSeller, makeProduct, b2cConfig } from '../helpers/factories.js';
import { CHANNELS, PRODUCT_STATUS } from '../../src/constants/status.js';
import Category from '../../src/models/Category.js';

/**
 * ==========================================================================
 *  THE CATEGORIES PAGE — GET /catalog/categories/browse
 * ==========================================================================
 *
 * Every category a shopper can buy something in, as a tree, each with its
 * product count and a picture: its own image, else a photo of the newest
 * product a shopper can see in it, else none.
 */

const BROWSE = '/api/v1/catalog/categories/browse';

async function category(name, parent = null, extra = {}) {
  const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-');
  const parentDoc = parent ? await Category.findById(parent._id) : null;
  return Category.create({
    name,
    slug,
    parent: parentDoc?._id ?? null,
    path: parentDoc ? `${parentDoc.path}${slug}/` : `/${slug}/`,
    depth: parentDoc ? parentDoc.depth + 1 : 0,
    ancestors: parentDoc ? [{ _id: parentDoc._id, name: parentDoc.name, slug: parentDoc.slug }] : [],
    isActive: true,
    ...extra,
  });
}

const image = (url, position = 0) => ({ url, kind: 'IMAGE', position });

async function product(seller, categoryDoc, { published = true, media = [], publishedAt = new Date() } = {}) {
  const doc = await makeProduct({ seller, category: categoryDoc._id, channels: [CHANNELS.B2C], b2c: b2cConfig(), media });
  if (published) {
    doc.status = PRODUCT_STATUS.PUBLISHED;
    doc.publishedAt = publishedAt;
    await doc.save();
  }
  return doc;
}

const byName = (nodes, name) => nodes.find((node) => node.name === name);

describe('the Categories page', () => {
  it('lists the tree, counting each category with everything beneath it', async () => {
    const { seller } = await makeSeller();
    const kitchen = await category('Kitchen');
    const mixers = await category('Mixers', kitchen);
    const grinders = await category('Grinders', kitchen);
    await product(seller, kitchen);
    await product(seller, mixers);
    await product(seller, mixers);
    await product(seller, grinders);

    const res = await api().get(BROWSE);

    expect(res.status).toBe(200);
    const kitchenNode = byName(res.body.data.categories, 'Kitchen');
    expect(kitchenNode).toEqual(
      expect.objectContaining({ id: kitchen.id, slug: 'kitchen', depth: 0, parentId: null, productCount: 4 }),
    );
    expect(kitchenNode.children.map((child) => [child.name, child.productCount, child.parentId])).toEqual(
      expect.arrayContaining([
        ['Mixers', 2, kitchen.id],
        ['Grinders', 1, kitchen.id],
      ]),
    );
  });

  it('leaves out a category with nothing a shopper can buy — unpublished products do not count', async () => {
    const { seller } = await makeSeller();
    const empty = await category('Empty Shelf');
    const drafts = await category('Only Drafts');
    await product(seller, drafts, { published: false });
    const live = await category('Live Shelf');
    await product(seller, live);

    const names = (await api().get(BROWSE)).body.data.categories.map((node) => node.name);

    expect(names).toContain('Live Shelf');
    expect(names).not.toContain(empty.name);
    expect(names).not.toContain('Only Drafts');
  });

  it('shows the category’s own image first, when an administrator set one', async () => {
    const { seller } = await makeSeller();
    const seeds = await category('Seeds', null, { image: { url: 'https://cdn.example/seeds.png' } });
    await product(seller, seeds, { media: [image('https://cdn.example/product.png')] });

    const node = byName((await api().get(BROWSE)).body.data.categories, 'Seeds');

    expect(node.picture).toEqual({ url: 'https://cdn.example/seeds.png', source: 'category' });
  });

  it('otherwise shows the newest product’s first image — from beneath it too', async () => {
    const { seller } = await makeSeller();
    const tools = await category('Tools');
    const drills = await category('Drills', tools);
    await product(seller, tools, {
      media: [image('https://cdn.example/old.png')],
      publishedAt: new Date('2026-01-01'),
    });
    await product(seller, drills, {
      media: [image('https://cdn.example/new-second.png', 1), image('https://cdn.example/new-first.png', 0)],
      publishedAt: new Date('2026-06-01'),
    });
    // Newer still, but unpublished: never a shop window.
    await product(seller, drills, { published: false, media: [image('https://cdn.example/draft.png')] });

    const node = byName((await api().get(BROWSE)).body.data.categories, 'Tools');

    expect(node.picture).toEqual({ url: 'https://cdn.example/new-first.png', source: 'product' });
    expect(byName(node.children, 'Drills').picture.url).toBe('https://cdn.example/new-first.png');
  });

  it('has no picture when nothing in it has one', async () => {
    const { seller } = await makeSeller();
    const plain = await category('Plain');
    await product(seller, plain);

    const node = byName((await api().get(BROWSE)).body.data.categories, 'Plain');

    expect(node.picture).toBeNull();
  });

  it('is public: no sign-in needed', async () => {
    const res = await api().get(BROWSE);
    expect(res.status).toBe(200);
    expect(Array.isArray(res.body.data.categories)).toBe(true);
  });
});
