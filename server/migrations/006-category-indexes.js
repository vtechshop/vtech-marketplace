/**
 * Phase C, Person 2 — categories.
 *
 * Two uniqueness rules, and they are deliberately different:
 *
 *   unique_slug_per_parent  { parent, slug } — a slug is unique among SIBLINGS.
 *     'accessories' may legitimately exist under both Electronics and Fashion;
 *     forcing global slug uniqueness would make a natural tree unnameable.
 *
 *   unique_category_path    { path } — the full materialised path IS globally
 *     unique, and that is what makes a category addressable by URL.
 *
 * Product indexes were already built by 001 and are unchanged — the frozen
 * schema was not touched in this phase.
 */

export const name = '006-category-indexes';

export async function up({ logger }) {
  const { default: Category } = await import('../src/models/Category.js');

  const dropped = await Category.syncIndexes();
  const built = await Category.collection.indexes();

  logger.info('Indexes synced: Category', {
    dropped: Array.isArray(dropped) ? dropped.length : 0,
    names: built.map((index) => index.name),
  });
}
