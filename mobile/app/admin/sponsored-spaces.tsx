import React, { useState } from 'react';
import { View } from 'react-native';
import { AdminGate, AdminScroll, Mono, Pager, QueryError } from '../../src/components/admin-finance';
import { PLACEMENTS, placementLabel } from '../../src/features/admin/ads/display';
import {
  useCreateSpace,
  useSetSpaceActive,
  useSponsoredSpaces,
  useUpdateSpace,
  type SponsoredSpace,
  type UpdateSpacePatch,
} from '../../src/features/admin/ads/useSpaces';
import { ADMIN_PERMISSIONS } from '../../src/features/admin/finance/access';
import { fieldErrorsOf, messageOf, rupeesToPaise } from '../../src/features/admin/finance/shared';
import { useCategories } from '../../src/features/catalog/useCatalog';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  Divider,
  EmptyState,
  Input,
  Loading,
  PageHeader,
  Row,
  Select,
  Sheet,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  SPONSORED SPACES — `pages/admin/AdminSponsoredSpaces.jsx`
 * ==========================================================================
 *
 * The advertising INVENTORY. This screen defines WHERE advertising can be sold.
 * It sells nothing: there is no bidding here, no auction, no payment and no
 * vendor.
 *
 * WHAT A SPACE IS
 * ---------------
 * A location on a page — "the banner above the product grid on Power Tools".
 * It has no advertiser and no product. Those belong to the monthly booking that
 * references the space, never to the space itself, which is what lets one space
 * be sold again every month with its history intact.
 *
 * THE KEY IS AN ADDRESS, NOT A LABEL
 * ----------------------------------
 * It is what the storefront and every auction refer to, so it cannot be changed
 * afterwards. The form says so, the edit sheet does not offer it, and the
 * server refuses it regardless of what this screen draws.
 *
 * Money is typed in rupees and sent as integer paise, because the schema
 * rejects a decimal outright.
 */

const EMPTY_FORM = {
  key: '',
  name: '',
  placement: 'HOME',
  categoryId: '',
  reservePrice: '',
  description: '',
};

/** Paise, as the rupees somebody would type. 150000 -> "1500", 150050 -> "1500.5". */
const paiseToRupeesInput = (paise: number) => String(paise / 100);

function CreateSpaceCard() {
  const createSpace = useCreateSpace();
  const categories = useCategories();

  const [form, setForm] = useState(EMPTY_FORM);
  const [dismissed, setDismissed] = useState<Record<string, boolean>>({});
  const [reserveError, setReserveError] = useState<string | null>(null);

  const isCategory = form.placement === 'CATEGORY';
  const serverErrors = fieldErrorsOf(createSpace.error);
  // A server complaint about a field stands until that field is edited.
  const errorFor = (name: string) => (dismissed[name] ? undefined : serverErrors[name]);

  const change = (name: keyof typeof EMPTY_FORM) => (value: string) => {
    setForm((current) => ({ ...current, [name]: value }));
    setDismissed((current) => ({ ...current, [name]: true }));
    if (name === 'reservePrice') setReserveError(null);
  };

  const categoryOptions = [
    { value: '', label: 'Select a category' },
    ...(categories.data?.categories ?? []).map((category) => ({ value: category.id, label: category.name })),
  ];

  const submit = () => {
    const reservePrice = rupeesToPaise(form.reservePrice.trim() || '0');
    if (reservePrice === null || reservePrice < 0) {
      setReserveError('Enter an amount of zero or more.');
      return;
    }

    setDismissed({});
    createSpace.mutate(
      {
        key: form.key.trim().toUpperCase(),
        name: form.name.trim(),
        placement: form.placement,
        // Sent only when the placement calls for it — the server refuses a home
        // page space that names a category, and rightly.
        ...(isCategory && form.categoryId ? { categoryId: form.categoryId } : {}),
        reservePrice,
        ...(form.description.trim() ? { description: form.description.trim() } : {}),
      },
      { onSuccess: () => setForm(EMPTY_FORM) },
    );
  };

  return (
    <Card style={{ gap: spacing.sm }} testID="space-create">
      <AppText variant="heading" accessibilityRole="header">
        Add a space
      </AppText>

      {createSpace.isError ? (
        <Alert tone="danger" testID="space-create-error">
          {messageOf(createSpace.error)}
        </Alert>
      ) : null}
      {createSpace.isSuccess ? (
        <Alert tone="success" testID="space-create-done">
          {`${createSpace.data.space.name} was created.`}
        </Alert>
      ) : null}

      <View>
        <Input
          label="Key"
          value={form.key}
          onChangeText={change('key')}
          autoCapitalize="characters"
          autoCorrect={false}
          error={errorFor('key')}
          hint="Permanent address, e.g. HOME_HERO. Capitals, numbers and underscores. It cannot be changed later."
          testID="space-key"
        />
        <Input
          label="Name"
          value={form.name}
          onChangeText={change('name')}
          error={errorFor('name')}
          hint="What a person calls this placement."
          testID="space-name"
        />
        <Select
          label="Placement"
          value={form.placement}
          options={PLACEMENTS}
          onChange={change('placement')}
          testID="space-placement"
        />
        {errorFor('placement') ? (
          <AppText variant="caption" color={colors.danger}>
            {errorFor('placement')}
          </AppText>
        ) : null}

        {/*
          Shown only for a category placement, because a home page space must
          NOT carry a category — the server refuses that pairing, and offering
          the field anyway would invite the error.
        */}
        {isCategory ? (
          <>
            <Select
              label="Category"
              value={form.categoryId}
              options={categoryOptions}
              onChange={change('categoryId')}
              testID="space-category"
            />
            {categories.isError ? (
              <AppText variant="caption" color={colors.danger}>
                {`Could not load the categories. ${messageOf(categories.error)}`}
              </AppText>
            ) : null}
            {errorFor('categoryId') ? (
              <AppText variant="caption" color={colors.danger}>
                {errorFor('categoryId')}
              </AppText>
            ) : null}
          </>
        ) : null}

        <Input
          label="Reserve price (₹)"
          keyboardType="decimal-pad"
          value={form.reservePrice}
          onChangeText={change('reservePrice')}
          error={reserveError ?? errorFor('reservePrice')}
          hint="The floor for a monthly bid. Leave at 0 for no floor."
          testID="space-reserve"
        />
        <Input
          label="Description"
          value={form.description}
          onChangeText={change('description')}
          maxLength={500}
          error={errorFor('description')}
          hint="Optional. Where on the page this sits."
          testID="space-description"
        />
      </View>

      <Button
        title="Create space"
        loading={createSpace.isPending}
        disabled={
          createSpace.isPending || !form.key.trim() || !form.name.trim() || (isCategory && !form.categoryId)
        }
        onPress={submit}
        testID="space-create-submit"
      />
    </Card>
  );
}

/**
 * Correcting a space: its name, its reserve price, its description.
 *
 * `PATCH /admin/sponsored-spaces/:spaceId`. Only what actually changed is sent
 * — the server refuses an empty patch. The key is not offered, and whether the
 * space is on sale is a different call with its own button.
 */
function EditSpaceSheet({ space, onClose }: { space: SponsoredSpace; onClose: () => void }) {
  const update = useUpdateSpace();

  const [name, setName] = useState(space.name);
  const [reserve, setReserve] = useState(paiseToRupeesInput(space.reservePrice ?? 0));
  const [description, setDescription] = useState(space.description ?? '');
  const [localError, setLocalError] = useState<string | null>(null);

  const serverErrors = fieldErrorsOf(update.error);
  const hasFieldError = Object.keys(serverErrors).length > 0;

  const submit = () => {
    const patch: UpdateSpacePatch = {};

    if (name.trim() !== space.name) patch.name = name.trim();

    const reservePrice = rupeesToPaise(reserve.trim() || '0');
    if (reservePrice === null || reservePrice < 0) {
      setLocalError('Enter an amount of zero or more.');
      return;
    }
    if (reservePrice !== space.reservePrice) patch.reservePrice = reservePrice;

    const nextDescription = description.trim();
    if (nextDescription !== (space.description ?? '')) patch.description = nextDescription || null;

    setLocalError(null);
    if (Object.keys(patch).length === 0) {
      onClose();
      return;
    }

    update.mutate({ spaceId: space.id, patch }, { onSuccess: onClose });
  };

  return (
    <Sheet
      open
      onClose={update.isPending ? () => undefined : onClose}
      title="Edit space"
      testID="space-edit-sheet"
      footer={
        <>
          <Button
            title="Save changes"
            loading={update.isPending}
            disabled={!name.trim()}
            onPress={submit}
            testID="space-edit-save"
          />
          <Button title="Cancel" variant="secondary" onPress={onClose} disabled={update.isPending} />
        </>
      }
    >
      <View style={{ gap: spacing.sm }}>
        <Mono>{space.key}</Mono>
        <AppText variant="caption" color={colors.muted}>
          The key is the space&apos;s permanent address and cannot be changed.
        </AppText>

        {update.isError && !hasFieldError ? <Alert tone="danger">{messageOf(update.error)}</Alert> : null}

        <View>
          <Input
            label="Name"
            value={name}
            onChangeText={setName}
            error={serverErrors.name}
            hint="What a person calls this placement."
            testID="space-edit-name"
          />
          <Input
            label="Reserve price (₹)"
            keyboardType="decimal-pad"
            value={reserve}
            onChangeText={(value) => {
              setReserve(value);
              setLocalError(null);
            }}
            error={localError ?? serverErrors.reservePrice}
            hint="The floor for a monthly bid. Leave at 0 for no floor."
            testID="space-edit-reserve"
          />
          <Input
            label="Description"
            value={description}
            onChangeText={setDescription}
            maxLength={500}
            error={serverErrors.description}
            hint="Optional. Where on the page this sits."
            testID="space-edit-description"
          />
        </View>
      </View>
    </Sheet>
  );
}

function Spaces() {
  const [page, setPage] = useState(1);
  const spaces = useSponsoredSpaces({ page, limit: 20 });
  const setActive = useSetSpaceActive();

  const [editing, setEditing] = useState<SponsoredSpace | null>(null);
  const [retiring, setRetiring] = useState<SponsoredSpace | null>(null);

  const items = spaces.data?.items ?? [];

  return (
    <>
      <AdminScroll refreshing={spaces.isRefetching} onRefresh={() => void spaces.refetch()} testID="admin-sponsored-spaces">
        <PageHeader
          title="Sponsored spaces"
          description="The fixed placements the platform sells. A space is a location only — the advertiser, the product and the month belong to the monthly booking that wins it."
        />

        <CreateSpaceCard />

        <Card style={{ gap: spacing.sm }}>
          <AppText variant="heading" accessibilityRole="header">
            All spaces
          </AppText>

          {spaces.isPending ? <Loading /> : null}

          {/* Guarded before anything reads `data`: a failure is not an empty list. */}
          {!spaces.isPending && spaces.isError ? (
            <QueryError
              title="Could not load sponsored spaces"
              error={spaces.error}
              onRetry={() => void spaces.refetch()}
              testID="spaces-error"
            />
          ) : null}

          {!spaces.isPending && !spaces.isError && items.length === 0 ? (
            <EmptyState
              title="No sponsored spaces yet"
              description="Create one above to start selling a placement."
            />
          ) : null}

          {setActive.isError ? (
            <Alert tone="danger" testID="space-active-error">
              {messageOf(setActive.error)}
            </Alert>
          ) : null}

          {!spaces.isPending && !spaces.isError
            ? items.map((space, index) => (
                <View key={space.id} testID={`space-${space.id}`} style={{ gap: spacing.sm }}>
                  {index > 0 ? <Divider /> : null}
                  <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                    <AppText variant="bodyStrong" style={{ flexShrink: 1 }}>
                      {space.name}
                    </AppText>
                    <Badge
                      label={space.isActive ? 'Active' : 'Retired'}
                      tone={space.isActive ? 'success' : 'neutral'}
                      testID={`space-state-${space.id}`}
                    />
                    <Badge label={placementLabel(space.placement)} />
                  </Row>
                  <Mono>{space.key}</Mono>
                  {space.description ? (
                    <AppText variant="small" color={colors.muted}>
                      {space.description}
                    </AppText>
                  ) : null}
                  <Row justify="space-between">
                    <AppText variant="caption" color={colors.muted}>
                      Reserve
                    </AppText>
                    <AppText variant="smallStrong" style={{ fontVariant: ['tabular-nums'] }}>
                      {formatMoney(space.reservePrice)}
                    </AppText>
                  </Row>
                  <Row gap={spacing.sm}>
                    <View style={{ flex: 1 }}>
                      <Button
                        title="Edit"
                        variant="secondary"
                        size="sm"
                        disabled={setActive.isPending}
                        onPress={() => setEditing(space)}
                        testID={`space-edit-${space.id}`}
                      />
                    </View>
                    <View style={{ flex: 1 }}>
                      <Button
                        title={space.isActive ? 'Retire' : 'Activate'}
                        variant="secondary"
                        size="sm"
                        disabled={setActive.isPending}
                        loading={setActive.isPending && setActive.variables?.spaceId === space.id}
                        onPress={() =>
                          // Retiring takes inventory off sale, so it asks first.
                          space.isActive
                            ? setRetiring(space)
                            : setActive.mutate({ spaceId: space.id, isActive: true })
                        }
                        testID={`space-toggle-${space.id}`}
                      />
                    </View>
                  </Row>
                </View>
              ))
            : null}

          {!spaces.isPending && !spaces.isError ? (
            <Pager pagination={spaces.data?.pagination} onPage={setPage} testID="spaces-pager" />
          ) : null}
        </Card>
      </AdminScroll>

      {editing ? <EditSpaceSheet key={editing.id} space={editing} onClose={() => setEditing(null)} /> : null}

      <ConfirmDialog
        open={retiring !== null}
        title="Retire this space?"
        message={
          retiring
            ? `${retiring.name} will be taken off sale. It can be activated again later, and its history is kept.`
            : undefined
        }
        confirmLabel="Retire"
        cancelLabel="Keep it active"
        destructive
        loading={setActive.isPending}
        onCancel={() => setRetiring(null)}
        onConfirm={() =>
          retiring &&
          setActive.mutate({ spaceId: retiring.id, isActive: false }, { onSettled: () => setRetiring(null) })
        }
        testID="space-retire-confirm"
      />
    </>
  );
}

export default function AdminSponsoredSpacesScreen() {
  return (
    <AdminGate title="Sponsored spaces" permission={ADMIN_PERMISSIONS.SPONSORSHIP_MODERATE}>
      <Spaces />
    </AdminGate>
  );
}
