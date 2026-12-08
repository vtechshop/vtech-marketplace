import React from 'react';
import { View } from 'react-native';
import { useRouter } from 'expo-router';
import { useAuth } from '../../auth/AuthProvider';
import { useRemoveSavedItem, useSavedStatus, useSaveItem } from '../../features/wishlist/useWishlist';
import { ApiError } from '../../api/client';
import { AppText, Button, colors, spacing } from '../../ui';

/**
 * The website's words for a product that cannot be bought right now
 * (`features/cart/ProductActions.jsx`) — said beside "Save for later", which is
 * the thing left to do.
 */
export const SOLD_OUT_HELP =
  'This product can’t be added to your cart right now. Save it for later to find it again.';

/** Why "Add to cart" is switched off, and what to do instead. Draws nothing unless sold out. */
export function SoldOutHelp({ soldOut, testID = 'sold-out-help' }: { soldOut: boolean; testID?: string }) {
  if (!soldOut) return null;
  return (
    <AppText variant="caption" color={colors.muted} testID={testID} accessibilityLiveRegion="polite">
      {SOLD_OUT_HELP}
    </AppText>
  );
}

/** Save for later / Saved — the same list as the website's `/wishlist`. */
export function SaveToggle({
  productId,
  testID = 'save-for-later',
  onSignIn,
}: {
  productId: string;
  testID?: string;
  /** Called just before a signed-out shopper is sent to sign in — a sheet closes itself here. */
  onSignIn?: () => void;
}) {
  const router = useRouter();
  const { isAuthenticated } = useAuth();
  const status = useSavedStatus(productId);
  const save = useSaveItem();
  const remove = useRemoveSavedItem();

  const saved = status.data?.saved ?? false;
  const busy = save.isPending || remove.isPending;
  const error = (save.error ?? remove.error) as ApiError | null;

  const onPress = () => {
    if (!isAuthenticated) {
      onSignIn?.();
      router.push({ pathname: '/(auth)/login', params: { next: `/product/${productId}` } });
      return;
    }
    if (saved) remove.mutate(productId);
    else save.mutate(productId);
  };

  return (
    <View style={{ gap: spacing.xs }}>
      <Button
        title={saved ? 'Saved — remove from saved items' : 'Save for later'}
        variant="secondary"
        onPress={onPress}
        loading={busy}
        testID={testID}
        accessibilityHint={saved ? 'Removes this from your saved items' : 'Adds this to your saved items'}
      />
      {error ? (
        <AppText variant="caption" color={colors.danger} accessibilityLiveRegion="polite">
          {error.message}
        </AppText>
      ) : null}
    </View>
  );
}

export default SaveToggle;
