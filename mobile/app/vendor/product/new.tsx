import React from 'react';
import { ProductEditor } from '../../../src/components/vendor/ProductEditor';

/**
 * `/vendor/product/new` — the website's `/vendor/products/new`.
 *
 * The form saves a DRAFT and moves on to the same product's edit screen, where
 * images, wholesale terms and the submission for review are.
 */
export default function NewProductScreen() {
  return <ProductEditor />;
}
