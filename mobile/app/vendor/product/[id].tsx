import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { ProductEditor } from '../../../src/components/vendor/ProductEditor';

/**
 * `/vendor/product/[id]` — the website's `/vendor/products/:productId`.
 *
 * The id only says WHICH product to ask for. Whether it is this seller's is the
 * server's decision: somebody else's product answers 404, and the editor says so.
 */
export default function EditProductScreen() {
  const { id } = useLocalSearchParams<{ id: string }>();
  return <ProductEditor productId={Array.isArray(id) ? id[0] : id} />;
}
