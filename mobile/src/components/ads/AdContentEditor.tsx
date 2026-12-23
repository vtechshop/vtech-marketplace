import React, { useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { Image } from 'expo-image';
import type { ApiError } from '../../api/client';
import { fieldError } from '../../features/ads/amount';
import { APPROVAL } from '../../features/spaces/bookingDisplay';
import {
  useBookingContent,
  useSaveContent,
  useSubmitContent,
  type Booking,
  type SaveContentInput,
} from '../../features/spaces/useSpaces';
import { Alert, AppText, Badge, Button, Input, Loading, Row, colors, radius, spacing } from '../../ui';
import { ProductPicker } from './Pickers';

/**
 * ==========================================================================
 *  THE CREATIVE FOR ONE WON, PAID PLACEMENT — `features/spaces/AdContentEditor.jsx`
 * ==========================================================================
 *
 * ONLY SHOWN FOR A PAID BOOKING, AND THAT IS NOT THE CONTROL. The caller checks
 * `booking.canAssignContent` before mounting this, which is a courtesy — every
 * route behind it refuses an unpaid booking server-side.
 *
 * THE DRAFT AND WHAT IS RUNNING ARE SHOWN SEPARATELY. `approvedContent` is the
 * snapshot that actually serves. Editing changes only the draft and sends it
 * back for review; the approved version keeps running until a moderator says
 * yes to the new one. Showing both is what makes that legible — otherwise a
 * seller who edits an approved ad would reasonably believe they had just
 * changed what shoppers see.
 *
 * THE IMAGE IS AN ADDRESS, as on the website: the content route accepts an
 * `https` URL and there is no upload route for placement artwork, so the field
 * takes the address of an image that is already hosted and shows it back.
 */

interface Form {
  productId: string;
  headline: string;
  subtext: string;
  imageUrl: string;
  ctaUrl: string;
}

const isHttps = (value: string) => /^https:\/\/\S+$/i.test(value.trim());

export function AdContentEditor({ booking }: { booking: Booking }) {
  const content = useBookingContent(booking.id);
  const save = useSaveContent();
  const submit = useSubmitContent();

  /**
   * The edits made in this session, or null while none have been. Derived
   * during render rather than copied into state: the server owns these values,
   * and null simply means "nothing typed yet, show what the server has".
   */
  const [draft, setDraft] = useState<Form | null>(null);
  const [failure, setFailure] = useState<ApiError | null>(null);

  if (content.isPending) return <Loading label="Loading…" />;

  if (content.isError) {
    const error = content.error as ApiError;
    return (
      <View style={{ gap: spacing.sm }}>
        <Alert tone="danger">{error.message}</Alert>
        {error.isRetryable ? (
          <Button title="Try again" variant="secondary" onPress={() => void content.refetch()} />
        ) : null}
      </View>
    );
  }

  const data = content.data;
  const approval = data.booking.approvalStatus ?? 'DRAFT';
  const approvalBadge = APPROVAL[approval] ?? { label: approval, tone: 'neutral' as const };
  const busy = save.isPending || submit.isPending;

  const form: Form = draft ?? {
    productId: data.content?.product ?? '',
    headline: data.content?.headline ?? '',
    subtext: data.content?.subtext ?? '',
    imageUrl: data.content?.imageUrl ?? '',
    ctaUrl: data.content?.ctaUrl ?? '',
  };

  const set = (key: keyof Form) => (value: string) => {
    setDraft({ ...form, [key]: value });
  };

  // Exactly the fields the website sends. An emptied field is sent as null,
  // which is how the server is told to clear it.
  const payload = (): SaveContentInput => ({
    bookingId: booking.id,
    productId: form.productId || null,
    headline: form.headline.trim() || null,
    subtext: form.subtext.trim() || null,
    imageUrl: form.imageUrl.trim() || null,
    ctaUrl: form.ctaUrl.trim() || null,
  });

  const run = async (action: () => Promise<unknown>) => {
    setFailure(null);
    try {
      await action();
    } catch (error) {
      setFailure(error as ApiError);
    }
  };

  const approved = data.approvedContent;

  return (
    <View style={styles.panel} testID={`ad-content-${booking.id}`}>
      <Row justify="space-between">
        <AppText variant="smallStrong">Ad creative</AppText>
        <Badge label={approvalBadge.label} tone={approvalBadge.tone} testID={`ad-content-status-${booking.id}`} />
      </Row>

      {failure ? (
        <Alert tone="danger" testID="ad-content-error">
          {failure.message}
        </Alert>
      ) : null}

      {approval === 'REJECTED' && data.booking.rejectionReason ? (
        <Alert tone="warning" title="Changes requested">
          {data.booking.rejectionReason}
        </Alert>
      ) : null}

      {approval === 'SUBMITTED' && approved ? (
        <Alert tone="info" title="Your change is being reviewed">
          The previously approved version is still running until this one is approved.
        </Alert>
      ) : null}

      {approval === 'SUBMITTED' && !approved ? (
        <Alert tone="info">This creative is with a moderator. Nothing runs until it is approved.</Alert>
      ) : null}

      <View>
        <ProductPicker
          label="Product to advertise"
          value={form.productId}
          onChange={(productId) => setDraft({ ...form, productId: productId ?? '' })}
          channel="B2C"
          sellableOnly
          error={fieldError(failure, 'productId') ?? fieldError(failure, 'product')}
          hint="Only your own published retail products can be advertised."
          testID="ad-content-product"
        />

        <Input
          label="Headline"
          value={form.headline}
          onChangeText={set('headline')}
          maxLength={200}
          error={fieldError(failure, 'headline')}
          testID="ad-content-headline"
        />
        <Input
          label="Supporting line"
          value={form.subtext}
          onChangeText={set('subtext')}
          maxLength={300}
          error={fieldError(failure, 'subtext')}
          testID="ad-content-subtext"
        />
        <Input
          label="Image URL"
          value={form.imageUrl}
          onChangeText={set('imageUrl')}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={500}
          error={fieldError(failure, 'imageUrl')}
          hint="Must be an https address."
          testID="ad-content-image-url"
        />
        {isHttps(form.imageUrl) ? (
          <View style={styles.preview}>
            <Image
              source={{ uri: form.imageUrl.trim() }}
              style={StyleSheet.absoluteFill}
              contentFit="contain"
              accessibilityLabel="The image at that address"
              testID="ad-content-image-preview"
            />
          </View>
        ) : null}
        <Input
          label="Link"
          value={form.ctaUrl}
          onChangeText={set('ctaUrl')}
          keyboardType="url"
          autoCapitalize="none"
          autoCorrect={false}
          maxLength={500}
          error={fieldError(failure, 'ctaUrl')}
          hint="Optional. A page on this website, for example /products/… — links to other websites are not allowed."
          testID="ad-content-link"
        />
      </View>

      <Button
        title="Save draft"
        variant="secondary"
        disabled={busy}
        loading={save.isPending && !submit.isPending}
        onPress={() => void run(() => save.mutateAsync(payload()))}
        testID="ad-content-save"
      />
      <Button
        title={approval === 'REJECTED' ? 'Resubmit for review' : 'Submit for review'}
        // The server refuses a second submission of something already in review.
        disabled={busy || approval === 'SUBMITTED'}
        loading={submit.isPending}
        onPress={() =>
          void run(async () => {
            // Saved first, as the website does, so what is reviewed is what is on screen.
            await save.mutateAsync(payload());
            await submit.mutateAsync({ bookingId: booking.id });
          })
        }
        testID="ad-content-submit"
      />

      {approved ? (
        <View style={styles.approved} testID="ad-content-approved">
          <AppText variant="overline" color={colors.muted}>
            CURRENTLY APPROVED
          </AppText>
          <AppText variant="small">{approved.headline ?? 'No headline'}</AppText>
          {approved.subtext ? (
            <AppText variant="small" color={colors.muted}>
              {approved.subtext}
            </AppText>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  panel: {
    gap: spacing.md,
    marginTop: spacing.md,
    padding: spacing.md,
    borderRadius: radius.md,
    backgroundColor: colors.surfaceMuted,
  },
  preview: {
    height: 140,
    marginBottom: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  approved: {
    gap: 2,
    padding: spacing.md,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
  },
});

export default AdContentEditor;
