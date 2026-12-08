import React, { useMemo, useState } from 'react';
import { View } from 'react-native';
import { Stack } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  QueryError,
  SkeletonRows,
  errorMessage,
  fieldError,
} from '../../src/components/admin';
import {
  useAdminCategories,
  useApproveCategory,
  useCreateCategory,
  useRejectCategory,
  useUpdateCategory,
} from '../../src/features/admin/core/useAdminCore';
import type { AdminCategory, CategoryPayload } from '../../src/features/admin/core/types';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  ConfirmDialog,
  EmptyState,
  Input,
  Row,
  Select,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  CATEGORIES — `pages/admin/AdminCategories.jsx`
 * ==========================================================================
 *
 * The tree every product is filed in. Sellers choose a category; they never
 * create one.
 *
 * WHAT THIS SCREEN DOES, AND WHAT IT DOES NOT. It lists every category
 * (switched-off ones included), adds one, and edits one. It does not delete:
 * the server has no delete, deliberately — a category with products under it
 * cannot simply vanish. One that should stop being offered is switched OFF,
 * and can be switched back on.
 *
 * The fields are the server's own and no others: name, parent, description,
 * position, default tax rate, and whether it is active. The slug and the path
 * are derived by the server and only shown here. Order among siblings is the
 * `position` field — lower numbers first.
 *
 * TAX IS TYPED AS A PERCENTAGE AND SENT AS BASIS POINTS. 18% is 1800 on the
 * wire. Rounded here because the schema takes an integer.
 *
 * On a phone the edit form opens in the row being edited, so the category and
 * its fields are on screen together.
 */

interface FormState {
  name: string;
  parentId: string;
  description: string;
  position: string;
  taxPercent: string;
}

type FormErrors = Partial<Record<keyof FormState, string>>;

const EMPTY_FORM: FormState = { name: '', parentId: '', description: '', position: '', taxPercent: '' };

/** Basis points as the percentage a person would type: 1800 -> "18", 550 -> "5.5". */
const toPercent = (basisPoints: number | null | undefined) =>
  basisPoints === null || basisPoints === undefined ? '' : String(basisPoints / 100);

function formFor(category: AdminCategory): FormState {
  return {
    name: category.name ?? '',
    parentId: category.parentId ?? '',
    description: category.description ?? '',
    position: category.position === null || category.position === undefined ? '' : String(category.position),
    taxPercent: toPercent(category.defaultTaxRateBasisPoints),
  };
}

/** What the form says, in the shape the endpoint takes. Blank optional fields are left out. */
function payloadFrom(form: FormState, isEdit: boolean): CategoryPayload {
  const payload: CategoryPayload = { name: form.name.trim() };

  // On an edit the parent is always stated, so "top level" can be chosen.
  if (isEdit || form.parentId) payload.parentId = form.parentId || null;
  if (form.description.trim() || isEdit) payload.description = form.description.trim();
  if (form.position !== '') payload.position = Number(form.position);
  if (form.taxPercent !== '') payload.defaultTaxRateBasisPoints = Math.round(Number(form.taxPercent) * 100);

  return payload;
}

/** Caught here so a slip is not a round trip. The server checks the same things again. */
function validate(form: FormState): FormErrors {
  const errors: FormErrors = {};
  if (!form.name.trim()) errors.name = 'Category name is required';
  if (form.position !== '' && (!Number.isInteger(Number(form.position)) || Number(form.position) < 0)) {
    errors.position = 'Position must be a whole number, 0 or more';
  }
  if (form.taxPercent !== '') {
    const rate = Number(form.taxPercent);
    if (Number.isNaN(rate) || rate < 0 || rate > 100) errors.taxPercent = 'Tax rate must be between 0 and 100';
  }
  return errors;
}

/** Add a category, or — given one — edit it. */
function CategoryForm({
  categories,
  editing,
  onDone,
  onCancel,
}: {
  categories: AdminCategory[];
  editing: AdminCategory | null;
  onDone: (message: string) => void;
  onCancel?: () => void;
}) {
  const createCategory = useCreateCategory();
  const updateCategory = useUpdateCategory();

  const [form, setForm] = useState<FormState>(editing ? formFor(editing) : EMPTY_FORM);
  const [errors, setErrors] = useState<FormErrors>({});

  const write = editing ? updateCategory : createCategory;
  const saving = write.isPending;
  const prefix = editing ? 'admin-category-edit' : 'admin-category-add';

  /**
   * A category cannot sit under itself or under anything inside it. The server
   * refuses that; not offering it is the courtesy.
   */
  const parentOptions = [
    { value: '', label: 'Top level (no parent)' },
    ...categories
      .filter(
        (category) =>
          !editing ||
          (category.id !== editing.id &&
            !(category.ancestors ?? []).some((ancestor) => ancestor.id === editing.id)),
      )
      .map((category) => ({ value: category.id, label: '— '.repeat(category.depth ?? 0) + category.name })),
  ];

  const set = (name: keyof FormState) => (value: string) => {
    setForm((current) => ({ ...current, [name]: value }));
    setErrors((current) => ({ ...current, [name]: undefined }));
  };

  const submit = () => {
    if (saving) return;

    const problems = validate(form);
    setErrors(problems);
    if (Object.keys(problems).length > 0) return;

    if (editing) {
      updateCategory.mutate(
        { categoryId: editing.id, patch: payloadFrom(form, true) },
        { onSuccess: (result) => onDone(`“${result.category.name}” was updated.`) },
      );
    } else {
      createCategory.mutate(payloadFrom(form, false), {
        onSuccess: (result) => {
          setForm(EMPTY_FORM);
          onDone(`“${result.category.name}” was added.`);
        },
      });
    }
  };

  // The server's refusal, as it gave it. Nothing was saved.
  const serverError = (name: string) => fieldError(write.error, name);

  return (
    <View testID={prefix}>
      {write.isError ? (
        <View style={{ marginBottom: spacing.md }}>
          <Alert tone="danger" testID={`${prefix}-error`}>
            {errorMessage(write.error)}
          </Alert>
        </View>
      ) : null}

      <Input
        label="Name"
        value={form.name}
        onChangeText={set('name')}
        maxLength={120}
        error={errors.name ?? serverError('name')}
        testID={`${prefix}-name`}
      />
      <Select
        label="Parent category"
        value={form.parentId}
        options={parentOptions}
        onChange={set('parentId')}
        testID={`${prefix}-parent`}
      />
      {serverError('parentId') ? (
        <AppText variant="caption" color={colors.danger} style={{ marginBottom: spacing.md }}>
          {serverError('parentId')}
        </AppText>
      ) : null}
      <Input
        label="Description"
        value={form.description}
        onChangeText={set('description')}
        maxLength={2000}
        multiline
        hint="Optional."
        error={serverError('description')}
        testID={`${prefix}-description`}
      />
      <Input
        label="Position"
        value={form.position}
        onChangeText={set('position')}
        keyboardType="number-pad"
        hint="Optional. Lower numbers are listed first among siblings."
        error={errors.position ?? serverError('position')}
        testID={`${prefix}-position`}
      />
      <Input
        label="Default tax rate (%)"
        value={form.taxPercent}
        onChangeText={set('taxPercent')}
        keyboardType="decimal-pad"
        hint="Optional. For example 18 for 18%."
        error={errors.taxPercent ?? serverError('defaultTaxRateBasisPoints')}
        testID={`${prefix}-tax`}
      />

      <Row gap={spacing.sm}>
        {editing && onCancel ? (
          <View style={{ flex: 1 }}>
            <Button
              title="Cancel"
              variant="secondary"
              disabled={saving}
              onPress={onCancel}
              testID={`${prefix}-cancel`}
            />
          </View>
        ) : null}
        <View style={{ flex: 1 }}>
          <Button
            title={editing ? 'Save changes' : 'Add category'}
            loading={saving}
            disabled={saving || !form.name.trim()}
            onPress={submit}
            testID={`${prefix}-save`}
          />
        </View>
      </Row>
    </View>
  );
}

const awaitingApproval = (category: AdminCategory) => category.approvalStatus === 'PENDING';

function formatDate(value: string | null | undefined) {
  if (!value) return '';
  const date = new Date(value);
  return Number.isNaN(date.getTime())
    ? ''
    : date.toLocaleDateString('en-IN', { day: 'numeric', month: 'short', year: 'numeric' });
}

/**
 * The categories sellers have asked for — the website's "Waiting for approval".
 * Approve switches one on and tells the seller; Reject needs a reason, which
 * the seller is sent, and deletes the request. Edit (in the list below) can
 * rename one first.
 */
function CategoryRequests({ requests, onDone }: { requests: AdminCategory[]; onDone: (message: string) => void }) {
  const approve = useApproveCategory();
  const reject = useRejectCategory();
  const [rejecting, setRejecting] = useState<string | null>(null);
  const [reason, setReason] = useState('');
  const [failure, setFailure] = useState<{ id: string; message: string } | null>(null);
  const busy = approve.isPending || reject.isPending;

  if (requests.length === 0) return null;

  return (
    <Card style={{ gap: spacing.md }} testID="admin-category-requests">
      <View style={{ gap: spacing.xs }}>
        <AppText variant="heading" accessibilityRole="header">
          Waiting for approval
        </AppText>
        <AppText variant="small" color={colors.muted}>
          New categories sellers have asked for. Nobody can see or choose one until it is approved.
        </AppText>
      </View>

      {requests.map((category) => (
        <View
          key={category.id}
          style={{ gap: spacing.sm, borderTopWidth: 1, borderTopColor: colors.border, paddingTop: spacing.md }}
          testID={`admin-category-request-${category.id}`}
        >
          <View style={{ gap: 2 }}>
            <AppText variant="bodyStrong">{category.name}</AppText>
            <AppText variant="caption" color={colors.muted}>
              {category.requestedBy?.businessName ? `Asked by ${category.requestedBy.businessName}` : 'Asked by a seller'}
              {category.requestedBy?.at ? ` · ${formatDate(category.requestedBy.at)}` : ''}
            </AppText>
          </View>

          {rejecting === category.id ? (
            <View style={{ gap: spacing.sm }}>
              <Input
                label="Reason (sent to the seller)"
                value={reason}
                onChangeText={setReason}
                maxLength={500}
                placeholder="e.g. Please use “Hand Tools” instead."
                testID={`admin-category-request-${category.id}-reason`}
              />
              <Row gap={spacing.sm}>
                <View style={{ flex: 1 }}>
                  <Button title="Cancel" variant="secondary" size="sm" onPress={() => setRejecting(null)} disabled={busy} />
                </View>
                <View style={{ flex: 1 }}>
                  <Button
                    title="Reject request"
                    variant="danger"
                    size="sm"
                    loading={reject.isPending}
                    disabled={busy || reason.trim().length < 3}
                    onPress={() => {
                      setFailure(null);
                      reject.mutate(
                        { categoryId: category.id, reason: reason.trim() },
                        {
                          onSuccess: () => {
                            setRejecting(null);
                            setReason('');
                            onDone(`“${category.name}” was rejected. The seller has been told why.`);
                          },
                          onError: (error) => setFailure({ id: category.id, message: errorMessage(error) }),
                        },
                      );
                    }}
                    testID={`admin-category-request-${category.id}-confirm-reject`}
                  />
                </View>
              </Row>
            </View>
          ) : (
            <Row gap={spacing.sm}>
              <View style={{ flex: 1 }}>
                <Button
                  title="Approve"
                  size="sm"
                  loading={approve.isPending && approve.variables === category.id}
                  disabled={busy}
                  onPress={() => {
                    setFailure(null);
                    approve.mutate(category.id, {
                      onSuccess: () => onDone(`“${category.name}” was approved. The seller has been told.`),
                      onError: (error) => setFailure({ id: category.id, message: errorMessage(error) }),
                    });
                  }}
                  testID={`admin-category-request-${category.id}-approve`}
                />
              </View>
              <View style={{ flex: 1 }}>
                <Button
                  title="Reject"
                  variant="ghost"
                  size="sm"
                  disabled={busy}
                  onPress={() => {
                    setRejecting(category.id);
                    setReason('');
                    setFailure(null);
                  }}
                  testID={`admin-category-request-${category.id}-reject`}
                />
              </View>
            </Row>
          )}

          {failure?.id === category.id ? (
            <Alert tone="danger" testID={`admin-category-request-${category.id}-error`}>
              {failure.message}
            </Alert>
          ) : null}
        </View>
      ))}
    </Card>
  );
}

function Categories() {
  const query = useAdminCategories();
  const updateCategory = useUpdateCategory();

  /** The category being edited, or null. */
  const [editingId, setEditingId] = useState<string | null>(null);
  const [saved, setSaved] = useState<string | null>(null);
  /** The category about to be switched off, held while the question is asked. */
  const [switchingOff, setSwitchingOff] = useState<AdminCategory | null>(null);
  /** A failed switch on or off, named by the row it belongs to. */
  const [toggleError, setToggleError] = useState<{ id: string; message: string } | null>(null);

  // Tree order: the server's `path` puts a child directly under its parent.
  const categories = useMemo(
    () => [...(query.data ?? [])].sort((a, b) => String(a.path ?? '').localeCompare(String(b.path ?? ''))),
    [query.data],
  );

  const setActive = (category: AdminCategory, isActive: boolean) => {
    setToggleError(null);
    updateCategory.mutate(
      { categoryId: category.id, patch: { isActive } },
      {
        onError: (error) => setToggleError({ id: category.id, message: errorMessage(error) }),
        onSettled: () => setSwitchingOff(null),
      },
    );
  };

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-categories">
      <AdminIntro
        title="Categories"
        description="The tree every product is filed in. Sellers choose from it, or ask for a new one that waits here for approval; only an administrator changes it."
      />

      {saved ? (
        <Alert tone="success" testID="admin-category-saved">
          {saved}
        </Alert>
      ) : null}

      {/* ------------------------------------------------ sellers' requests */}
      <CategoryRequests requests={categories.filter(awaitingApproval)} onDone={setSaved} />

      {/* ------------------------------------------------------------ add */}
      <Card style={{ gap: spacing.md }}>
        <AppText variant="heading" accessibilityRole="header">
          Add a category
        </AppText>
        <CategoryForm categories={categories} editing={null} onDone={setSaved} />
      </Card>

      {/* ----------------------------------------------------------- list */}
      <AppText variant="heading" accessibilityRole="header">
        All categories
      </AppText>

      {query.isPending ? <SkeletonRows label="Loading…" /> : null}

      {/* Guarded before anything reads the list: a failed read is not an empty tree. */}
      {query.isError ? (
        <QueryError
          title="Could not load the categories"
          error={query.error}
          onRetry={() => query.refetch()}
          testID="admin-categories-error"
        />
      ) : null}

      {!query.isPending && !query.isError && categories.length === 0 ? (
        <EmptyState
          title="No categories yet"
          description="Add the first one above. Sellers cannot list a product until there is a category to file it in."
        />
      ) : null}

      {!query.isError
        ? categories.map((category) => {
            const editing = editingId === category.id;
            const hasTax =
              category.defaultTaxRateBasisPoints !== null && category.defaultTaxRateBasisPoints !== undefined;

            return (
              <Card
                key={category.id}
                // Indented by depth, so the tree reads as a tree.
                style={{ gap: spacing.md, marginLeft: Math.min(category.depth ?? 0, 4) * spacing.md }}
                testID={`admin-category-${category.id}`}
              >
                <View style={{ gap: spacing.xs }}>
                  <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                    <AppText variant="bodyStrong">{category.name}</AppText>
                    <Badge
                      tone={awaitingApproval(category) ? 'warning' : category.isActive ? 'success' : 'neutral'}
                      label={
                        awaitingApproval(category)
                          ? 'Waiting for approval'
                          : category.isActive
                            ? 'Active'
                            : 'Switched off'
                      }
                      testID={`admin-category-${category.id}-status`}
                    />
                    {hasTax ? <Badge label={`Tax ${toPercent(category.defaultTaxRateBasisPoints)}%`} /> : null}
                  </Row>
                  <AppText variant="caption" color={colors.muted}>
                    {category.path ?? category.slug}
                  </AppText>
                  {category.description ? (
                    <AppText variant="small" color={colors.muted}>
                      {category.description}
                    </AppText>
                  ) : null}
                </View>

                {editing ? (
                  <CategoryForm
                    categories={categories}
                    editing={category}
                    onCancel={() => setEditingId(null)}
                    onDone={(message) => {
                      setSaved(message);
                      setEditingId(null);
                    }}
                  />
                ) : (
                  <Row gap={spacing.sm}>
                    <View style={{ flex: 1 }}>
                      <Button
                        title="Edit"
                        variant="secondary"
                        size="sm"
                        onPress={() => {
                          setSaved(null);
                          setEditingId(category.id);
                        }}
                        testID={`admin-category-${category.id}-edit`}
                      />
                    </View>
                    {/* A request goes live by being approved, above — not switched on here. */}
                    {awaitingApproval(category) ? null : (
                    <View style={{ flex: 1 }}>
                      <Button
                        title={category.isActive ? 'Switch off' : 'Switch on'}
                        variant="ghost"
                        size="sm"
                        disabled={updateCategory.isPending}
                        onPress={() => (category.isActive ? setSwitchingOff(category) : setActive(category, true))}
                        testID={`admin-category-${category.id}-toggle`}
                      />
                    </View>
                    )}
                  </Row>
                )}

                {toggleError?.id === category.id ? (
                  <Alert tone="danger" testID={`admin-category-${category.id}-error`}>
                    {toggleError.message}
                  </Alert>
                ) : null}
              </Card>
            );
          })
        : null}

      <ConfirmDialog
        open={Boolean(switchingOff)}
        title={switchingOff ? `Switch off “${switchingOff.name}”?` : ''}
        message="Sellers will no longer be offered it. Products already filed under it stay filed, and it can be switched back on."
        confirmLabel="Switch off"
        destructive
        loading={updateCategory.isPending}
        onCancel={() => setSwitchingOff(null)}
        onConfirm={() => switchingOff && setActive(switchingOff, false)}
        testID="admin-category-switch-off"
      />
    </AdminScroll>
  );
}

export default function AdminCategoriesScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Categories' }} />
      <AdminGate permission={PERMISSIONS.CATEGORY_MANAGE}>
        <Categories />
      </AdminGate>
    </>
  );
}
