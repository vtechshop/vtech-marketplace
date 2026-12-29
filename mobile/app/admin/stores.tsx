import React, { useState } from 'react';
import { ScrollView, View } from 'react-native';
import { Stack, useRouter } from 'expo-router';
import {
  AdminGate,
  AdminIntro,
  AdminScroll,
  ListStatus,
  Pager,
  formatDate,
} from '../../src/components/admin';
import { STORE_STATUS_LABELS, useAdminStores, type StoreStatus } from '../../src/features/admin/stores/useAdminStores';
import { PERMISSIONS } from '../../src/features/admin/permissions';
import { AppText, Badge, Card, Chip, Input, Row, colors, spacing } from '../../src/ui';

/**
 * ==========================================================================
 *  STORES (SaaS S5) — website: pages/admin/AdminStores.jsx
 * ==========================================================================
 *
 * Every seller's store, searchable by name or address, filtered by status, and
 * the address requests waiting for a decision (oldest first). A store opens
 * `store/[id]`, where it can be suspended or its request decided. No contact
 * details in this list. The same endpoint and permission as the website; the
 * server also needs the `stores` switch on.
 */

const STATUSES = Object.keys(STORE_STATUS_LABELS) as StoreStatus[];

function Stores() {
  const router = useRouter();
  const [term, setTerm] = useState('');
  const [q, setQ] = useState('');
  const [status, setStatus] = useState<StoreStatus | ''>('');
  const [requests, setRequests] = useState(false);
  // S6d. Stores whose design shoppers see; stores whose design was removed.
  const [design, setDesign] = useState<'' | 'published' | 'removed'>('');
  const [page, setPage] = useState(1);
  const query = useAdminStores({
    q,
    status: requests ? '' : status,
    slugRequest: requests ? 'PENDING' : '',
    design: requests ? '' : design,
    page,
    limit: 20,
  });
  const pending = query.data?.pendingSlugRequests ?? 0;

  return (
    <AdminScroll refreshing={query.isRefetching} onRefresh={() => query.refetch()} testID="admin-stores">
      <AdminIntro
        title="Stores"
        description="Sellers’ stores. Suspend a store, or decide a request to change a live store’s address."
      />

      <Row gap={spacing.sm}>
        <Chip
          label="All stores"
          selected={!requests}
          onPress={() => {
            setRequests(false);
            setPage(1);
          }}
          testID="admin-stores-tab-all"
        />
        <Chip
          label={pending > 0 ? `Address requests (${pending})` : 'Address requests'}
          selected={requests}
          onPress={() => {
            setRequests(true);
            setPage(1);
          }}
          testID="admin-stores-tab-requests"
        />
      </Row>

      <Input
        label="Search stores"
        placeholder="Store name or address"
        value={term}
        onChangeText={setTerm}
        returnKeyType="search"
        onSubmitEditing={() => {
          setQ(term.trim());
          setPage(1);
        }}
        maxLength={80}
        autoCapitalize="none"
        testID="admin-stores-search"
      />

      {!requests ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
          <Chip label="Any status" selected={status === ''} onPress={() => setStatus('')} compact testID="admin-stores-status-any" />
          {STATUSES.map((value) => (
            <Chip
              key={value}
              label={STORE_STATUS_LABELS[value].label}
              selected={status === value}
              onPress={() => {
                setStatus(value);
                setPage(1);
              }}
              compact
              testID={`admin-stores-status-${value}`}
            />
          ))}
        </ScrollView>
      ) : null}
      {!requests ? (
        <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={{ gap: spacing.sm }}>
          {(
            [
              ['', 'Any design'],
              ['published', 'Design published'],
              ['removed', 'Design removed'],
            ] as const
          ).map(([value, text]) => (
            <Chip
              key={value || 'any'}
              label={text}
              selected={design === value}
              onPress={() => {
                setDesign(value);
                setPage(1);
              }}
              compact
              testID={`admin-stores-design-${value || 'any'}`}
            />
          ))}
        </ScrollView>
      ) : null}

      <ListStatus
        query={query}
        label="the stores"
        emptyTitle={requests ? 'No address requests' : 'No stores'}
        emptyDescription={requests ? 'No address requests are waiting.' : q ? `No store matches “${q}”.` : 'No stores yet.'}
        testID="admin-stores"
      />

      {query.data?.items.map((store) => {
        const { label, tone } = STORE_STATUS_LABELS[store.status] ?? { label: store.status, tone: 'neutral' as const };
        const asking = store.slugRequest?.status === 'PENDING';
        return (
          <Card
            key={store.id}
            onPress={() => router.push(`/admin/store/${store.id}` as never)}
            accessibilityLabel={`${store.name}, ${label}`}
            style={{ gap: spacing.xs }}
            testID="admin-stores-row"
          >
            <Row gap={spacing.sm} style={{ flexWrap: 'wrap', alignItems: 'center' }}>
              <AppText variant="bodyStrong">{store.name}</AppText>
              <Badge label={label} tone={tone} />
              {asking ? <Badge label="Address request" tone="warning" /> : null}
              {store.design?.removed ? <Badge label="Design removed" tone="danger" /> : null}
            </Row>
            <AppText variant="caption" color={colors.muted}>
              {store.path}
              {asking ? ` → /store/${store.slugRequest?.slug}` : ''}
            </AppText>
            <View>
              <AppText variant="caption" color={colors.muted}>
                {store.seller?.businessName ?? 'Seller'} ·{' '}
                {requests ? `asked ${formatDate(store.slugRequest?.requestedAt)}` : `changed ${formatDate(store.updatedAt)}`}
              </AppText>
            </View>
          </Card>
        );
      })}

      <Pager pagination={query.data?.pagination} onPage={setPage} noun="stores" testID="admin-stores-pager" />
    </AdminScroll>
  );
}

export default function AdminStoresScreen() {
  return (
    <>
      <Stack.Screen options={{ title: 'Stores' }} />
      <AdminGate permission={PERMISSIONS.STORE_READ_ANY}>
        <Stores />
      </AdminGate>
    </>
  );
}
