import asyncHandler from '../../../utils/asyncHandler.js';
import { sendCreated } from '../../../utils/ApiResponse.js';
import categoryService from '../../../services/category.service.js';

/**
 * ==========================================================================
 *  VENDOR CATEGORIES — adding one, and nothing else.
 * ==========================================================================
 *
 * WHY THIS EXISTS
 * ---------------
 * A seller filing a product has to choose a category, and until now the only
 * way to add a missing one was to ask an administrator. The product form had a
 * dropdown that could not be extended, so the honest answer to "my category
 * isn't here" was "wait".
 *
 * WHAT IT DOES NOT DO
 * -------------------
 * There is no update, no delete, no re-parent and no deactivate here, and that
 * is the point. Curating the tree is `CATEGORY_MANAGE`, which the vendor bundle
 * does not carry: renaming or moving a category rewrites every descendant's
 * materialised path, and one seller must not be able to restructure the
 * catalogue every other seller files into.
 *
 * THE NARROWNESS IS IN THE SCHEMA, NOT JUST THE PERMISSION
 * --------------------------------------------------------
 * `createVendorCategorySchema` accepts a NAME and nothing else, so a crafted
 * request cannot pass `parentId`, `position` or `defaultTaxRateBasisPoints` —
 * `validate()` strips anything undeclared before this handler runs. The
 * administrator's own schema still accepts all of those; this one deliberately
 * does not. A permission says who may call; the schema says what they may say.
 *
 * NO BUSINESS LOGIC LIVES HERE
 * ----------------------------
 * `category.service.js::createCategory` is the one implementation: it slugifies
 * the name, derives `path`, `depth` and `ancestors`, and translates a duplicate
 * key into `ApiError.conflict`. Writing any of that again would be a second
 * copy to keep in step with the first, and the two would disagree the first
 * time either changed. The admin route calls exactly the same function.
 *
 * Categories created here are ROOT-level, because the request carries no
 * parent. That is the least privileged shape that satisfies the need: a new
 * top-level node is visible and easy for an administrator to re-file with
 * CATEGORY_MANAGE, whereas letting a seller choose a parent would be letting
 * them place nodes anywhere in the tree.
 */

export const createCategory = asyncHandler(async (req, res) => {
  const category = await categoryService.createCategory({
    name: req.validated.body.name,
  });

  return sendCreated(res, {
    message: 'Category created',
    data: { category: category.toPublicJSON() },
  });
});

export default { createCategory };
