import React, { useState } from 'react';
import { FlatList, KeyboardAvoidingView, Platform, ScrollView, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import { ApiError } from '../../src/api/client';
import { CategoryPicker, ProductPicker } from '../../src/components/ads/Pickers';
import { Pager, SpendBar } from '../../src/components/ads/parts';
import { fieldError, toMinor } from '../../src/features/ads/amount';
import {
  CAMPAIGN_STATUS_FILTERS,
  campaignLabel,
  campaignTone,
  dateLabel,
  spendPercent,
} from '../../src/features/ads/campaignDisplay';
import {
  dateInputToIso,
  useCreateCampaign,
  useVendorCampaigns,
  type Campaign,
  type CampaignTarget,
  type CreateCampaignInput,
} from '../../src/features/ads/useAds';
import { formatMoney } from '../../src/lib/money';
import {
  Alert,
  AppText,
  Badge,
  Button,
  Card,
  EmptyState,
  ErrorState,
  Input,
  Loading,
  PageHeader,
  Row,
  Select,
  colors,
  spacing,
} from '../../src/ui';

/**
 * ==========================================================================
 *  SPONSORED ADS — `pages/vendor/VendorCampaigns.jsx`
 * ==========================================================================
 *
 * The seller's advertising desk: every campaign, filtered by status, and the
 * form that starts a new one.
 *
 * WHAT THE LIST LEADS WITH is status and budget consumed, because those are the
 * two things a seller checks: "is it running?" and "how much is left?". A
 * campaign that has quietly ended because its budget ran out looks identical to
 * one still running unless the screen says so.
 *
 * Budget arithmetic is the SERVER's, entirely. `spend`, `budget` and
 * `remainingBudget` are three figures it sends and this screen shows; none is
 * worked out from the others, because a "remaining" derived on a phone would
 * disagree with the ledger the moment a click landed.
 *
 * What a seller can DO to a campaign — submit, pause, resume, end, reopen — is
 * on the campaign's own screen, as on the website.
 */

const TARGETS = [
  { value: 'PRODUCT', label: 'One product' },
  { value: 'CATEGORY', label: 'A category of my products' },
];

const BLANK = {
  name: '',
  targetType: 'PRODUCT' as CampaignTarget,
  productId: '',
  categoryId: '',
  budget: '',
  bidAmount: '',
  startAt: '',
  endAt: '',
};

type FormState = typeof BLANK;

/**
 * Create a campaign.
 *
 * Money is typed in rupees and converted to paise ONCE, at this boundary.
 * Nothing between the field and the API sees a decimal, and the server rejects
 * one at the schema if it ever did.
 *
 * The form does not check eligibility. It cannot: whether a product is
 * publishable, owned by this seller and in the retail channel is a server
 * question, and a client that guessed would either block a legitimate campaign
 * or promise one the API then refuses.
 *
 * Dates are typed as `YYYY-MM-DD` — what the website's date field holds — and
 * sent as the same timestamp it sends.
 */
function CreateCampaignForm({ onDone }: { onDone: () => void }) {
  const create = useCreateCampaign();
  const [form, setForm] = useState<FormState>(BLANK);
  const [problems, setProblems] = useState<Partial<Record<keyof FormState, string>>>({});

  const set = (key: keyof FormState) => (value: string) => {
    setForm((previous) => ({ ...previous, [key]: value }));
    setProblems((previous) => ({ ...previous, [key]: undefined }));
  };

  const error = create.error as ApiError | null;
  const problem = (key: keyof FormState) => problems[key] ?? fieldError(error, key);

  const submit = () => {
    const budget = toMinor(form.budget);
    const bidAmount = toMinor(form.bidAmount);
    const startAt = dateInputToIso(form.startAt);
    const endAt = dateInputToIso(form.endAt);

    const found: Partial<Record<keyof FormState, string>> = {};
    if (!form.name.trim()) found.name = 'Give the campaign a name';
    if (budget === null) found.budget = 'Enter an amount in rupees, e.g. 1000.00';
    if (bidAmount === null) found.bidAmount = 'Enter an amount in rupees, e.g. 10.00';
    if (startAt === null) found.startAt = 'Enter a date as YYYY-MM-DD';
    if (endAt === null) found.endAt = 'Enter a date as YYYY-MM-DD';

    setProblems(found);
    if (budget === null || bidAmount === null || startAt === null || endAt === null || !form.name.trim()) {
      return;
    }

    const input: CreateCampaignInput = {
      name: form.name.trim(),
      targetType: form.targetType,
      budget,
      bidAmount,
      startAt,
      endAt,
    };
    // The target that matches the type, and only that one. With none chosen the
    // server answers with the field to fix.
    if (form.targetType === 'PRODUCT' && form.productId) input.productId = form.productId;
    if (form.targetType === 'CATEGORY' && form.categoryId) input.categoryId = form.categoryId;

    create.mutate(input, { onSuccess: onDone });
  };

  // The server reports a missing target against `productId` for either type.
  const targetProblem = fieldError(error, form.targetType === 'PRODUCT' ? 'productId' : 'categoryId');

  return (
    <KeyboardAvoidingView
      style={{ flex: 1, backgroundColor: colors.background }}
      behavior={Platform.OS === 'ios' ? 'padding' : undefined}
    >
      <Stack.Screen options={{ title: 'New sponsored campaign' }} />
      <ScrollView contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }} keyboardShouldPersistTaps="handled">
        {error ? (
          <Alert tone="danger" testID="campaign-create-error">
            {error.message}
          </Alert>
        ) : null}

        <Alert tone="info">
          Your campaign is saved as a draft. It only starts running once you submit it and our team approves it.
        </Alert>

        <Card>
          <Input
            label="Campaign name"
            value={form.name}
            onChangeText={set('name')}
            maxLength={120}
            error={problem('name')}
            hint="For your own reference. Customers never see it."
            testID="campaign-name"
          />

          <Select
            label="Advertise"
            value={form.targetType}
            options={TARGETS}
            onChange={(value) => set('targetType')(value)}
            testID="campaign-target-type"
          />

          {form.targetType === 'PRODUCT' ? (
            <ProductPicker
              label="Product"
              value={form.productId}
              onChange={(productId) => set('productId')(productId ?? '')}
              sellableOnly
              error={targetProblem}
              hint="Search your own products by name or SKU. Only a published one can be advertised."
              testID="campaign-product"
            />
          ) : (
            <CategoryPicker
              label="Category"
              value={form.categoryId}
              onChange={(categoryId) => set('categoryId')(categoryId ?? '')}
              error={targetProblem ?? fieldError(error, 'productId')}
              hint="Your newest published product in this category will be shown."
              testID="campaign-category"
            />
          )}

          <Input
            label="Total budget"
            value={form.budget}
            onChangeText={set('budget')}
            keyboardType="decimal-pad"
            placeholder="1000.00"
            error={problem('budget')}
            hint="You are never charged more than this."
            testID="campaign-budget"
          />
          <Input
            label="Cost per click"
            value={form.bidAmount}
            onChangeText={set('bidAmount')}
            keyboardType="decimal-pad"
            placeholder="10.00"
            error={problem('bidAmount')}
            hint="A higher bid is shown before a lower one."
            testID="campaign-bid"
          />

          <Input
            label="Starts"
            value={form.startAt}
            onChangeText={set('startAt')}
            keyboardType="numbers-and-punctuation"
            placeholder="YYYY-MM-DD"
            maxLength={10}
            autoCorrect={false}
            error={problem('startAt')}
            testID="campaign-starts"
          />
          <Input
            label="Ends"
            value={form.endAt}
            onChangeText={set('endAt')}
            keyboardType="numbers-and-punctuation"
            placeholder="YYYY-MM-DD"
            maxLength={10}
            autoCorrect={false}
            error={problem('endAt')}
            testID="campaign-ends"
          />
        </Card>

        <Button title="Save as draft" onPress={submit} loading={create.isPending} testID="campaign-save" />
        <Button
          title="Cancel"
          variant="secondary"
          onPress={onDone}
          disabled={create.isPending}
          testID="campaign-cancel"
        />
      </ScrollView>
    </KeyboardAvoidingView>
  );
}

function CampaignCard({ campaign, onOpen }: { campaign: Campaign; onOpen: () => void }) {
  return (
    <Card testID={`campaign-${campaign.id}`} onPress={onOpen} accessibilityLabel={`Open ${campaign.name}`}>
      <Row justify="space-between" align="flex-start">
        <View style={{ flex: 1, paddingRight: spacing.md }}>
          <AppText variant="bodyStrong" numberOfLines={2}>
            {campaign.name}
          </AppText>
        </View>
        <View style={{ alignItems: 'flex-end', gap: spacing.xs }}>
          <Badge
            label={campaignLabel(campaign.status)}
            tone={campaignTone(campaign.status)}
            testID={`campaign-status-${campaign.id}`}
          />
          {campaign.isServable ? <Badge label="Live now" tone="success" /> : null}
        </View>
      </Row>

      <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.xs }}>
        {campaign.targetType === 'PRODUCT' ? 'One product' : 'A category'} · {dateLabel(campaign.startAt)} to{' '}
        {dateLabel(campaign.endAt)}
      </AppText>

      {/* Three server figures, displayed. None derived from the others. */}
      <View style={{ marginTop: spacing.md, gap: spacing.xs }}>
        <Row justify="space-between">
          <AppText variant="caption" color={colors.muted} style={{ flexShrink: 1 }}>
            {formatMoney(campaign.spend)} of {formatMoney(campaign.budget)} spent
          </AppText>
          <AppText variant="caption" color={colors.muted} style={{ fontVariant: ['tabular-nums'] }}>
            {formatMoney(campaign.remainingBudget)} left
          </AppText>
        </Row>
        <SpendBar percent={spendPercent(campaign)} />
      </View>

      <AppText variant="caption" color={colors.muted} style={{ marginTop: spacing.sm }}>
        {campaign.stats?.impressions ?? 0} shown · {campaign.stats?.clicks ?? 0} clicked
      </AppText>
    </Card>
  );
}

export default function VendorCampaigns() {
  const router = useRouter();

  const [status, setStatus] = useState('');
  const [page, setPage] = useState(1);
  const [creating, setCreating] = useState(false);

  const campaigns = useVendorCampaigns({ page, limit: 20, ...(status ? { status } : {}) });

  if (creating) {
    return (
      <CreateCampaignForm
        onDone={() => {
          setCreating(false);
          setPage(1);
        }}
      />
    );
  }

  const error = campaigns.error as ApiError | null;
  const items = campaigns.data?.items ?? [];

  return (
    <>
      <Stack.Screen options={{ title: 'Sponsored ads' }} />
      <FlatList
        data={campaigns.isError ? [] : items}
        keyExtractor={(campaign) => campaign.id}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md, flexGrow: 1 }}
        keyboardShouldPersistTaps="handled"
        refreshing={campaigns.isRefetching && !campaigns.isPlaceholderData}
        onRefresh={() => void campaigns.refetch()}
        ListHeaderComponent={
          <View style={{ gap: spacing.md }}>
            <PageHeader
              title="Sponsored ads"
              description="Pay for placement on the storefront for products you already list. You are charged per click, never more than your budget."
            />
            <Button title="New campaign" onPress={() => setCreating(true)} testID="campaign-new" />
            <Select
              label="Filter by status"
              value={status}
              options={CAMPAIGN_STATUS_FILTERS}
              onChange={(value) => {
                setStatus(value);
                setPage(1);
              }}
              testID="campaign-status-filter"
            />
          </View>
        }
        ListEmptyComponent={
          campaigns.isPending ? (
            <Loading label="Loading campaigns…" />
          ) : campaigns.isError ? (
            <ErrorState
              title="Could not load your campaigns"
              message={error?.message}
              onRetry={error?.isRetryable ? () => void campaigns.refetch() : undefined}
              testID="campaigns-error"
            />
          ) : (
            <EmptyState
              title={status ? 'Nothing with that status' : 'No campaigns yet'}
              description={
                status
                  ? 'Try a different filter.'
                  : 'Advertise a published product to have it appear in the sponsored row on the storefront.'
              }
              actionLabel={status ? undefined : 'Create a campaign'}
              onAction={status ? undefined : () => setCreating(true)}
            />
          )
        }
        renderItem={({ item }) => (
          <CampaignCard campaign={item} onOpen={() => router.push(`/vendor/campaign/${item.id}` as never)} />
        )}
        ListFooterComponent={
          campaigns.isError ? null : (
            <Pager
              pagination={campaigns.data?.pagination}
              onPage={setPage}
              busy={campaigns.isFetching}
              testID="campaigns-pager"
            />
          )
        }
      />
    </>
  );
}
