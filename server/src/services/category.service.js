import mongoose from 'mongoose';
import Category from '../models/Category.js';
import ApiError from '../utils/ApiError.js';
import { withTransaction } from '../utils/withTransaction.js';

/**
 * Category tree. Person 2 (platform).
 *
 * Curated by admins; read by everyone. Person 1's storefront consumes the read
 * helpers here for browse and breadcrumbs and never writes.
 */

/** URL-safe slug from a display name. */
export function slugify(value) {
  return String(value)
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 160);
}

async function resolveParent(parentId) {
  if (!parentId) return null;
  if (!mongoose.isValidObjectId(parentId)) throw ApiError.badRequest('Invalid parent category');

  const parent = await Category.findById(parentId);
  if (!parent) throw ApiError.badRequest('Parent category not found');
  return parent;
}

/** Derive path, depth and ancestors from a parent. */
function derivePlacement(parent, slug) {
  if (!parent) {
    return { path: `/${slug}/`, depth: 0, ancestors: [] };
  }
  return {
    path: `${parent.path}${slug}/`,
    depth: parent.depth + 1,
    ancestors: [
      ...parent.ancestors,
      { category: parent._id, name: parent.name, slug: parent.slug },
    ],
  };
}

export async function createCategory({ name, parentId = null, description, position, defaultTaxRateBasisPoints, image } = {}) {
  if (!name?.trim()) throw ApiError.badRequest('Category name is required');

  const parent = await resolveParent(parentId);
  const slug = slugify(name);
  if (!slug) throw ApiError.badRequest('Category name must contain letters or numbers');

  const placement = derivePlacement(parent, slug);

  try {
    return await Category.create({
      name: name.trim(),
      slug,
      parent: parent?._id ?? null,
      description: description ?? null,
      position: position ?? 0,
      defaultTaxRateBasisPoints: defaultTaxRateBasisPoints ?? parent?.defaultTaxRateBasisPoints ?? 0,
      image: image ?? {},
      ...placement,
    });
  } catch (error) {
    if (error?.code === 11000) {
      throw ApiError.conflict('A category with this name already exists in the same place');
    }
    throw error;
  }
}

/**
 * Rename or move a category.
 *
 * A rename changes this node's slug, and therefore the `path` of every
 * descendant. Rewriting them in a transaction is what stops the tree ending up
 * with orphans whose path points at a name that no longer exists — a state that
 * would silently break every prefix query beneath it.
 */
export async function updateCategory(categoryId, patch) {
  if (!mongoose.isValidObjectId(categoryId)) throw ApiError.notFound('Category not found');

  const category = await Category.findById(categoryId);
  if (!category) throw ApiError.notFound('Category not found');

  const renaming = patch.name !== undefined && slugify(patch.name) !== category.slug;
  const moving = patch.parentId !== undefined && String(patch.parentId ?? '') !== String(category.parent ?? '');

  if (moving) {
    const target = await resolveParent(patch.parentId);
    // A node cannot become its own descendant; that would detach the subtree
    // from the root and make it unreachable.
    if (target && (target._id.equals(category._id) || target.path.startsWith(category.path))) {
      throw ApiError.badRequest('A category cannot be moved inside itself');
    }
  }

  return withTransaction(async (session) => {
    const oldPath = category.path;

    if (patch.name !== undefined) {
      category.name = patch.name.trim();
      category.slug = slugify(patch.name);
    }
    if (patch.description !== undefined) category.description = patch.description;
    if (patch.position !== undefined) category.position = patch.position;
    if (patch.isActive !== undefined) category.isActive = patch.isActive;
    if (patch.defaultTaxRateBasisPoints !== undefined) {
      category.defaultTaxRateBasisPoints = patch.defaultTaxRateBasisPoints;
    }
    if (patch.image !== undefined) category.image = patch.image;

    if (renaming || moving) {
      const parent = await resolveParent(moving ? patch.parentId : category.parent);
      const placement = derivePlacement(parent, category.slug);
      category.parent = parent?._id ?? null;
      category.path = placement.path;
      category.depth = placement.depth;
      category.ancestors = placement.ancestors;
    }

    await category.save({ session });

    if (renaming || moving) {
      const descendants = await Category.find({
        path: { $regex: `^${oldPath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}.+` },
      }).session(session);

      for (const descendant of descendants) {
        const suffix = descendant.path.slice(oldPath.length);
        descendant.path = `${category.path}${suffix}`;
        descendant.depth = descendant.path.split('/').filter(Boolean).length - 1;
        await descendant.save({ session });
      }
    }

    return category;
  }, { label: 'updateCategory' });
}

/** Every active category, root-first then curated order. */
export async function listCategories({ activeOnly = true, parentId } = {}) {
  const filter = {};
  if (activeOnly) filter.isActive = true;
  if (parentId !== undefined) filter.parent = parentId || null;

  return Category.find(filter).sort({ depth: 1, position: 1, name: 1 });
}

export async function getCategory(categoryId) {
  if (!mongoose.isValidObjectId(categoryId)) throw ApiError.notFound('Category not found');
  const category = await Category.findById(categoryId);
  if (!category) throw ApiError.notFound('Category not found');
  return category;
}

/**
 * Assert a category exists and may be assigned to a product.
 *
 * Products go on LEAF-ish categories in practice, but the rule enforced here is
 * only that the category is active — forbidding non-leaf assignment would break
 * legitimate catalogues where a top-level "Services" has no children.
 */
export async function assertAssignable(categoryId) {
  const category = await getCategory(categoryId);
  if (!category.isActive) {
    throw ApiError.badRequest('That category is not currently available');
  }
  return category;
}

/** Ids of a category and everything beneath it — for "browse this branch". */
export async function getDescendantIds(categoryId) {
  const category = await getCategory(categoryId);
  const safe = category.path.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const descendants = await Category.find({ path: { $regex: `^${safe}` } }).select('_id');
  return descendants.map((entry) => entry._id);
}

export const categoryService = Object.freeze({
  slugify,
  createCategory,
  updateCategory,
  listCategories,
  getCategory,
  assertAssignable,
  getDescendantIds,
});

export default categoryService;
