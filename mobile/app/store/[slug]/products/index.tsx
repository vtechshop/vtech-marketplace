import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { StoreScreenContent } from '../../../../src/features/stores/StoreFront';

/**
 * SaaS S6c. A store's every product — the website's /store/:slug/products
 * (the "All products" menu link): the store screen without its home page
 * sections, with the compact header.
 */
export default function StoreCatalogScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  return <StoreScreenContent slug={slug} view="catalog" />;
}
