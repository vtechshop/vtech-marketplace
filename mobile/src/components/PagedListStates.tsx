import React from 'react';
import { View } from 'react-native';
import { Alert, AppText, Button, Loading, colors, spacing } from '../ui';
import {
  failureMessage,
  loadNextOnRequest,
  nextPageFailed,
  refreshFailed,
  type PagedQuery,
} from '../lib/pagedList';

/**
 * The two things a paged list says about a failure that is NOT the whole
 * list's — see `lib/pagedList.ts` for which failure is which.
 *
 * Both leave the rows alone. Both show the server's own words. Neither asks
 * again by itself: each has a "Try again" for a person to press.
 */

/**
 * The foot of the list: the next page on its way, or the next page that failed.
 *
 * `what` names the rows ("orders", "requests") for the heading.
 */
export function PagedListFoot({
  query,
  what,
  testID,
}: {
  query: PagedQuery;
  what: string;
  testID?: string;
}) {
  if (query.isFetchingNextPage) {
    return (
      <View testID={testID ? `${testID}-more-loading` : undefined}>
        <Loading label="Loading more…" />
      </View>
    );
  }

  if (!nextPageFailed(query)) return null;

  return (
    // What is above stays as it is; this is only about the page after it.
    <View
      style={{ gap: spacing.sm }}
      accessibilityLiveRegion="polite"
      testID={testID ? `${testID}-more-error` : undefined}
    >
      <AppText variant="smallStrong" color={colors.danger}>
        Could not load more {what}
      </AppText>
      <AppText variant="small" color={colors.muted}>
        {failureMessage(query)}
      </AppText>
      <Button
        title="Try again"
        variant="secondary"
        fullWidth={false}
        onPress={() => loadNextOnRequest(query)}
        testID={testID ? `${testID}-more-retry` : undefined}
      />
    </View>
  );
}

/** Above the list: a refresh that failed, with the rows it could not replace still shown. */
export function PagedListRefreshError({ query, testID }: { query: PagedQuery; testID?: string }) {
  if (!refreshFailed(query)) return null;

  return (
    <View style={{ marginBottom: spacing.md }}>
      <Alert
        tone="danger"
        title="Could not refresh this list"
        testID={testID ? `${testID}-refresh-error` : undefined}
      >
        <AppText variant="small" color={colors.inkSoft}>
          {failureMessage(query)}
        </AppText>
        <View style={{ marginTop: spacing.sm }}>
          <Button
            title="Try again"
            variant="secondary"
            size="sm"
            fullWidth={false}
            loading={query.isRefetching}
            onPress={() => void query.refetch()}
            testID={testID ? `${testID}-refresh-retry` : undefined}
          />
        </View>
      </Alert>
    </View>
  );
}
