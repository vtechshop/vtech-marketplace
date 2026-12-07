import React, { useState } from 'react';
import { Pressable, View } from 'react-native';
import { ApiError } from '../../api/client';
import { useCategoryRequests, useRequestCategory, type SellerCategory } from '../../features/vendor/sellerProducts';
import { Alert, AppText, Button, Input, Sheet, colors, spacing } from '../../ui';

/**
 * ==========================================================================
 *  ASK FOR A CATEGORY — `client/src/features/vendor/AddCategoryModal.jsx`
 * ==========================================================================
 *
 * Under the product form's category list: "Can't find your category?" opens a
 * sheet that sends a REQUEST. The category waits, switched off, until an
 * administrator approves it, and the seller is notified either way — so it is
 * not added to the list, and nothing is chosen for them.
 *
 * A name the catalogue already has under another spelling is refused by the
 * server, which names it; where it is one this form can choose, the sheet
 * offers to choose it instead.
 */
export function RequestCategory({
  categories,
  onChoose,
}: {
  /** What the form's list holds — to offer an existing category by its id. */
  categories: SellerCategory[];
  onChoose: (categoryId: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [existing, setExisting] = useState<SellerCategory | null>(null);
  const [sent, setSent] = useState<string | null>(null);
  const request = useRequestCategory();
  const waiting = useCategoryRequests(open);

  const start = () => {
    setName('');
    setError(null);
    setExisting(null);
    setSent(null);
    request.reset();
    setOpen(true);
  };

  const send = () => {
    const trimmed = name.trim();
    if (!trimmed) {
      setError('Enter a category name.');
      return;
    }
    setError(null);
    setExisting(null);
    request.mutate(trimmed, {
      onSuccess: (data) => setSent(data.category?.name ?? trimmed),
      onError: (err) => {
        const fields = err instanceof ApiError ? err.fieldErrors : [];
        setError(fields.find((f) => f.field === 'name')?.message ?? err.message ?? 'Could not send the request.');
        const existingId = fields.find((f) => f.field === 'existingCategoryId')?.message;
        setExisting(categories.find((category) => category.id === existingId) ?? null);
      },
    });
  };

  const pending = waiting.data ?? [];

  return (
    <>
      <Pressable
        onPress={start}
        accessibilityRole="button"
        hitSlop={8}
        style={{ alignSelf: 'flex-start', marginBottom: spacing.md }}
        testID="request-category"
      >
        <AppText variant="smallStrong" color={colors.primary}>
          Can’t find your category? Request a new one
        </AppText>
      </Pressable>

      <Sheet open={open} onClose={() => setOpen(false)} title="Request a New Category" testID="request-category-sheet">
        {sent ? (
          <View style={{ gap: spacing.md }} testID="request-category-sent">
            <Alert tone="success" title="Sent for approval">
              {`“${sent}” will appear in the category list once an administrator approves it. You will get a notification either way. Meanwhile you can save this product under another category and change it later.`}
            </Alert>
            <Button title="Done" onPress={() => setOpen(false)} />
          </View>
        ) : (
          <View style={{ gap: spacing.sm }}>
            <Input
              label="Category name"
              value={name}
              onChangeText={(value) => {
                setName(value);
                setError(null);
                setExisting(null);
              }}
              maxLength={120}
              placeholder="e.g. Hand Tools"
              error={error ?? undefined}
              autoFocus
              testID="request-category-name"
            />
            <AppText variant="caption" color={colors.muted}>
              An administrator approves it before it can be used. Names already in the list are refused.
            </AppText>

            {existing ? (
              <Button
                title={`Use “${existing.name}”`}
                variant="secondary"
                onPress={() => {
                  onChoose(existing.id);
                  setOpen(false);
                }}
                testID="request-category-use-existing"
              />
            ) : null}

            {pending.length > 0 ? (
              <View
                style={{ backgroundColor: colors.surfaceMuted, borderRadius: 12, padding: spacing.md, gap: 2 }}
                testID="request-category-waiting"
              >
                <AppText variant="overline" color={colors.muted}>
                  Waiting for approval
                </AppText>
                {pending.map((category) => (
                  <AppText key={category.id} variant="small" color={colors.inkSoft}>
                    {category.name}
                  </AppText>
                ))}
              </View>
            ) : null}

            <Button
              title={request.isPending ? 'Sending…' : 'Send for approval'}
              onPress={send}
              loading={request.isPending}
              disabled={request.isPending}
              testID="request-category-send"
            />
          </View>
        )}
      </Sheet>
    </>
  );
}
