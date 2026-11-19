/**
 * "Unpublish" and "Delete" beside Edit on the seller's product list.
 *
 * Neither is a new operation. Both are the seller status change the API already
 * has, `PATCH /vendor/products/:id/status`, and the server's product state
 * machine decides whether it is allowed:
 *
 *   Unpublish  { status: 'DRAFT' }     PUBLISHED -> DRAFT
 *   Delete     { status: 'ARCHIVED' }  -> ARCHIVED, which is final. The product
 *                                       is kept, never erased.
 *
 * The lists below only decide which buttons to SHOW, so a seller is not
 * offered a button that can only be refused. They copy the server's table;
 * they enforce nothing, and a refusal from the server is shown as it is.
 *
 * Mobile keeps the same lists and wording in
 * `mobile/src/features/vendor/sellerProducts.ts`.
 */

/** Only a product on sale can be taken off sale. */
export const UNPUBLISHABLE_STATUSES = Object.freeze(['PUBLISHED']);

/**
 * Every status with an edge to ARCHIVED. Not PENDING_REVIEW (withdraw it from
 * review first) and not ARCHIVED (already deleted). SUSPENDED is included: a
 * suspended product can be retired, and archiving is final, so it can never
 * be used to put the product back on sale.
 */
export const DELETABLE_STATUSES = Object.freeze(['DRAFT', 'APPROVED', 'PUBLISHED', 'REJECTED', 'SUSPENDED']);

export const PRODUCT_ACTIONS = Object.freeze({
  unpublish: {
    status: 'DRAFT',
    title: 'Unpublish this product?',
    confirmLabel: 'Unpublish',
    explain: (product) =>
      `“${product.name}” comes off sale straight away on the retail and wholesale storefronts, and anyone who already has it in their cart can no longer buy it. It moves to Draft. To sell it again, submit it for review: it goes live only once it is approved. Orders already placed, your stock and the product’s history are kept.`,
    done: (product) => `“${product.name}” is unpublished and back in Draft. Submit it for review when you want to sell it again.`,
  },
  delete: {
    status: 'ARCHIVED',
    title: 'Delete this product?',
    confirmLabel: 'Delete product',
    explain: (product) =>
      `“${product.name}” is archived: it comes off sale everywhere and can no longer be edited, submitted or put back on sale. This cannot be undone. It is not erased: it stays in your list under Archived, and the orders, invoices, payments, stock records and history that refer to it are all kept. Its SKU, ${product.sku}, stays with the archived product.`,
    done: (product) => `“${product.name}” is deleted. It is archived and kept for your records under Archived.`,
  },
});

/** Which of the two actions this product's status allows. */
export function availableProductActions(status) {
  return {
    unpublish: UNPUBLISHABLE_STATUSES.includes(status),
    delete: DELETABLE_STATUSES.includes(status),
  };
}
