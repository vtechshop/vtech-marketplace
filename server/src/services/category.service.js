import mongoose from 'mongoose';
import Category, { CATEGORY_APPROVAL } from '../models/Category.js';
import SellerProfile from '../models/SellerProfile.js';
import ApiError from '../utils/ApiError.js';
import { withTransaction } from '../utils/withTransaction.js';
import { DOMAIN_EVENTS, emit } from '../domain/events.js';
import { recordAudit } from './auditLog.service.js';
import { AUDIT_ACTIONS } from '../models/AuditLog.js';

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
    if (patch.isActive !== undefined) {
      // A seller's request goes live by being APPROVED — which tells the seller
      // and is audited as such — never by being quietly switched on.
      if (patch.isActive === true && category.approvalStatus === CATEGORY_APPROVAL.PENDING) {
        throw ApiError.badRequest('This category is waiting for approval. Approve it to switch it on.');
      }
      category.isActive = patch.isActive;
    }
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

/* ========================================================================== *
 * A seller's request for a new category
 * ========================================================================== */

/**
 * WHEN TWO NAMES ARE "THE SAME CATEGORY"
 * --------------------------------------
 * A seller cannot add a category the tree already has under another spelling.
 * Two names are the same when, after reducing each to its words —
 *
 *   - lower case, `&` read as "and", punctuation and spacing ignored;
 *   - "and", "the", "of", "for" dropped;
 *   - each English word made singular ("Accessories" → "accessory");
 *   - the words' order ignored ("Accessories Mobile" = "Mobile Accessories") —
 *
 * they have the same words, or differ only by one slip of typing in ONE word
 * long enough to be sure it is a slip: one letter (added, missing, changed or
 * two swapped) in a word of 6+ letters, two in a word of 10+. A short word, or
 * one with a digit in it, must match exactly, so "Seeds" and "Feeds" — and
 * "Model 2024" and "Model 2025" — stay two categories.
 *
 * Every category counts — at any depth, switched off, or still waiting for
 * approval — so a request cannot duplicate one that is already waiting either.
 */
const NAME_FILLER = new Set(['and', 'the', 'of', 'for']);

function singular(word) {
  if (!/^[a-z]+$/.test(word) || word.length <= 3) return word;
  if (word.endsWith('ies') && word.length > 4) return `${word.slice(0, -3)}y`;
  if (/(?:sses|shes|ches|xes|zes)$/.test(word)) return word.slice(0, -2);
  if (/(?:ss|us|is)$/.test(word)) return word;
  if (word.endsWith('s')) return word.slice(0, -1);
  return word;
}

/** A name reduced to its words, sorted — see above. */
export function categoryNameWords(name) {
  const words = String(name ?? '')
    .normalize('NFKC')
    .toLowerCase()
    .replace(/&/g, ' and ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word && !NAME_FILLER.has(word))
    .map(singular);
  return [...new Set(words)].sort();
}

/** Edits between two words, a swap of neighbours counting as one. */
function typingDistance(a, b) {
  const rows = a.length + 1;
  const cols = b.length + 1;
  const d = Array.from({ length: rows }, (_, i) => [i, ...Array(cols - 1).fill(0)]);
  for (let j = 0; j < cols; j += 1) d[0][j] = j;
  for (let i = 1; i < rows; i += 1) {
    for (let j = 1; j < cols; j += 1) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      d[i][j] = Math.min(d[i - 1][j] + 1, d[i][j - 1] + 1, d[i - 1][j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) {
        d[i][j] = Math.min(d[i][j], d[i - 2][j - 2] + 1);
      }
    }
  }
  return d[a.length][b.length];
}

/** Slips forgiven in a word: none in a short word, or one with a digit in it ("2024" is not "2025"). */
const slipsAllowed = (word) => (/\p{N}/u.test(word) ? 0 : word.length >= 10 ? 2 : word.length >= 6 ? 1 : 0);

/** Whether two names are the same category, by the rules above. */
export function isSameCategoryName(left, right) {
  const a = categoryNameWords(left);
  const b = categoryNameWords(right);
  if (a.length === 0 || a.length !== b.length) return false;

  const unmatchedA = a.filter((word) => !b.includes(word));
  const unmatchedB = b.filter((word) => !a.includes(word));
  if (unmatchedA.length === 0 && unmatchedB.length === 0) return true;
  if (unmatchedA.length !== 1 || unmatchedB.length !== 1) return false;

  const [x] = unmatchedA;
  const [y] = unmatchedB;
  const allowed = Math.min(slipsAllowed(x), slipsAllowed(y));
  return allowed > 0 && typingDistance(x, y) <= allowed;
}

/** "Electronics › Mobiles", from the stored ancestors. */
function breadcrumb(category) {
  return [...(category.ancestors ?? []).map((ancestor) => ancestor.name), category.name].join(' › ');
}

/** The category the tree already has under this name, or null. */
export async function findSameCategory(name) {
  const all = await Category.find({})
    .select('_id name ancestors isActive approvalStatus')
    .lean();
  return all.find((category) => isSameCategoryName(name, category.name)) ?? null;
}

/**
 * A seller asks for a category the product form does not have.
 *
 * It is created SWITCHED OFF and PENDING, at the top level (a seller does not
 * choose where it goes): nobody can see or choose it until an administrator
 * approves it. A name the tree already has is refused with that category named
 * — and its id as a second field error, `existingCategoryId`, so a form can
 * offer to choose it instead.
 */
export async function requestCategory({ name, userId, sellerId, req } = {}) {
  if (!name?.trim()) throw ApiError.badRequest('Category name is required');
  const slug = slugify(name);
  if (!slug) throw ApiError.badRequest('Category name must contain letters or numbers');

  const same = await findSameCategory(name);
  if (same) {
    const where = breadcrumb(same);
    const message =
      same.approvalStatus === CATEGORY_APPROVAL.PENDING
        ? `“${where}” has already been requested and is waiting for approval.`
        : same.isActive
          ? `“${where}” already exists. Choose it from the category list.`
          : `“${where}” already exists but is switched off. Contact the platform to use it.`;
    throw ApiError.conflict(message, {
      code: 'CATEGORY_EXISTS',
      errors: [
        { field: 'name', message },
        { field: 'existingCategoryId', message: same._id.toString() },
      ],
    });
  }

  let category;
  try {
    category = await Category.create({
      name: name.trim(),
      slug,
      parent: null,
      ...derivePlacement(null, slug),
      isActive: false,
      approvalStatus: CATEGORY_APPROVAL.PENDING,
      requestedBy: userId ?? null,
      requestedBySeller: sellerId ?? null,
      requestedAt: new Date(),
    });
  } catch (error) {
    // Two requests for the same new name at the same moment: one wins.
    if (error?.code === 11000) {
      throw ApiError.conflict('This category has already been requested and is waiting for approval.', {
        code: 'CATEGORY_EXISTS',
      });
    }
    throw error;
  }

  await recordAudit({
    req,
    actor: userId,
    seller: sellerId,
    action: AUDIT_ACTIONS.CATEGORY_REQUESTED,
    resourceType: 'Category',
    resourceId: category._id,
    after: { name: category.name },
  }).catch(() => {});
  await emit(DOMAIN_EVENTS.CATEGORY_REQUESTED, {
    categoryId: category._id.toString(),
    categoryName: category.name,
    sellerId: sellerId ? String(sellerId) : null,
  });

  return category;
}

/** A seller's own requests still waiting — the product form says so. */
export async function listSellerRequests(sellerId) {
  return Category.find({ requestedBySeller: sellerId, approvalStatus: CATEGORY_APPROVAL.PENDING }).sort({
    requestedAt: -1,
  });
}

async function pendingRequest(categoryId) {
  const category = await getCategory(categoryId);
  if (category.approvalStatus !== CATEGORY_APPROVAL.PENDING) {
    throw ApiError.conflict('This category is not waiting for approval.');
  }
  return category;
}

/**
 * An administrator accepts a seller's request: the category is switched on and
 * can be chosen from then on. The administrator may rename it first (the
 * ordinary update) — approving takes it as it stands.
 */
export async function approveCategory(categoryId, { actor, req } = {}) {
  const category = await pendingRequest(categoryId);

  category.approvalStatus = CATEGORY_APPROVAL.APPROVED;
  category.isActive = true;
  category.approvedBy = actor ?? null;
  category.approvedAt = new Date();
  await category.save();

  await recordAudit({
    req,
    actor,
    seller: category.requestedBySeller,
    action: AUDIT_ACTIONS.CATEGORY_APPROVED,
    resourceType: 'Category',
    resourceId: category._id,
    after: { name: category.name },
  }).catch(() => {});
  await emit(DOMAIN_EVENTS.CATEGORY_APPROVED, {
    categoryId: category._id.toString(),
    categoryName: category.name,
    sellerId: category.requestedBySeller ? category.requestedBySeller.toString() : null,
  });

  return category;
}

/**
 * An administrator refuses a request. It is DELETED — it was never offered to
 * anybody, so nothing was filed under it — which frees its name; the seller is
 * told why, and the audit log keeps the record.
 */
export async function rejectCategory(categoryId, { reason, actor, req } = {}) {
  const category = await pendingRequest(categoryId);

  const removed = await Category.deleteOne({ _id: category._id, approvalStatus: CATEGORY_APPROVAL.PENDING });
  if (removed.deletedCount !== 1) throw ApiError.conflict('This category is not waiting for approval.');

  await recordAudit({
    req,
    actor,
    seller: category.requestedBySeller,
    action: AUDIT_ACTIONS.CATEGORY_REJECTED,
    resourceType: 'Category',
    resourceId: category._id,
    before: { name: category.name },
    message: reason,
  }).catch(() => {});
  await emit(DOMAIN_EVENTS.CATEGORY_REJECTED, {
    categoryId: category._id.toString(),
    categoryName: category.name,
    sellerId: category.requestedBySeller ? category.requestedBySeller.toString() : null,
    reason,
  });

  return { id: category._id.toString(), name: category.name };
}

/** Who asked, for the administrator's list: the seller's business name. */
export async function requestersFor(categories) {
  const ids = [...new Set(categories.map((c) => c.requestedBySeller?.toString()).filter(Boolean))];
  if (ids.length === 0) return new Map();
  const sellers = await SellerProfile.find({ _id: { $in: ids } }).select('businessName').lean();
  return new Map(sellers.map((seller) => [seller._id.toString(), seller.businessName]));
}

export const categoryService = Object.freeze({
  slugify,
  createCategory,
  updateCategory,
  listCategories,
  getCategory,
  assertAssignable,
  getDescendantIds,
  categoryNameWords,
  isSameCategoryName,
  findSameCategory,
  requestCategory,
  listSellerRequests,
  approveCategory,
  rejectCategory,
  requestersFor,
});

export default categoryService;
