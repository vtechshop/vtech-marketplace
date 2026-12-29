import React from 'react';
import { useLocalSearchParams } from 'expo-router';
import { StoreScreenContent } from '../../src/features/stores/StoreFront';

/**
 * A SELLER'S STORE (SaaS S4a) — the website's /store/:slug, on a phone.
 * Drawn by src/features/stores/StoreFront.tsx, which the store's
 * every-product screen (S6c) shares.
 */
export default function StoreScreen() {
  const { slug } = useLocalSearchParams<{ slug: string }>();
  return <StoreScreenContent slug={slug} view="home" />;
}
