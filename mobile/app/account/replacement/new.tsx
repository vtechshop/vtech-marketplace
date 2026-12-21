import React, { useState } from 'react';
import { Pressable, ScrollView, View } from 'react-native';
import { Image } from 'expo-image';
import { Stack, useLocalSearchParams, useRouter } from 'expo-router';
import { ApiError } from '../../../src/api/client';
import { useOrder } from '../../../src/features/commerce/useCommerce';
import {
  LIMITS,
  REPLACEMENT_COPY,
  REPLACEMENT_REASON_OPTIONS,
  isPhotoStorageOff,
  notAllowedMessage,
  serverFieldError,
  validateRequestForm,
  windowUntilText,
} from '../../../src/features/replacements/replacementDisplay';
import {
  useCreateReplacement,
  useUploadReplacementPhoto,
  type UploadedEvidence,
} from '../../../src/features/replacements/useReplacements';
import { SellerImagePicker } from '../../../src/components/vendor/SellerImagePicker';
import { LineThumb } from '../../../src/components/customer/LineBits';
import {
  Alert,
  AppText,
  Button,
  Card,
  ErrorState,
  Input,
  KeyboardScreen,
  Loading,
  Row,
  Select,
  colors,
  radius,
  spacing,
} from '../../../src/ui';

/**
 * ==========================================================================
 *  REQUEST A REPLACEMENT — one line of a delivered retail order
 * ==========================================================================
 *
 * Opened from "Request replacement" on the order, with the line already
 * chosen. Whether the line may be asked for, the deadline and whether photos
 * can be added all come from the order's `replacement` block — this screen
 * reads the order again rather than trusting what it was opened with.
 *
 * PHOTOS ARE OPTIONAL, AND OFTEN UNAVAILABLE. Where the server says photo
 * storage is off, the picker is not offered and the form says so; the request
 * is still sent. Each photo is uploaded as it is chosen, into the customer's
 * own private folder, and only its handle is sent with the request.
 *
 * THE SERVER CHECKS EVERYTHING AGAIN. Its refusals are shown beside the field
 * they are about: the quantity, the reason, the description, a photo — and an
 * order-level refusal (409: the window closed, the line already has a request)
 * beside the item.
 */
export default function RequestReplacementScreen() {
  const router = useRouter();
  const { orderId, itemId } = useLocalSearchParams<{ orderId: string; itemId: string }>();
  const order = useOrder(orderId);
  const create = useCreateReplacement();
  const upload = useUploadReplacementPhoto();

  const [quantity, setQuantity] = useState(1);
  const [reason, setReason] = useState('');
  const [description, setDescription] = useState('');
  const [photos, setPhotos] = useState<UploadedEvidence[]>([]);
  const [storageOff, setStorageOff] = useState(false);
  const [checked, setChecked] = useState<Partial<Record<'reason' | 'description' | 'quantity', string>>>({});
  const [createdId, setCreatedId] = useState<string | null>(null);

  const title = <Stack.Screen options={{ title: 'Request replacement' }} />;

  if (order.isPending) {
    return (
      <>
        {title}
        <Loading label="Loading your order…" />
      </>
    );
  }

  if (order.isError || !order.data) {
    const error = order.error as ApiError | null;
    return (
      <>
        {title}
        <ErrorState
          error={error}
          title={error?.status === 404 ? 'Order not found' : 'Could not load this order'}
          message={error?.status === 404 ? 'This order does not exist, or it is not yours.' : error?.message}
          onRetry={error?.isRetryable ? () => void order.refetch() : undefined}
          testID="replacement-form-load-error"
        />
      </>
    );
  }

  const { order: detail } = order.data;
  const block = order.data.replacement ?? null;
  const line = detail.items.find((entry) => entry.id === itemId);
  const entry = block?.items.find((candidate) => candidate.itemId === itemId);

  /* ------------------------------------------------------------ sent */
  if (createdId) {
    return (
      <ScrollView
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      >
        {title}
        <Alert tone="success" testID="replacement-success">
          {REPLACEMENT_COPY.success}
        </Alert>
        <Button
          title="View request"
          onPress={() => router.replace(`/account/replacement/${createdId}` as never)}
          testID="replacement-success-open"
        />
        <Button
          title="Back to order"
          variant="secondary"
          onPress={() => router.back()}
          testID="replacement-success-order"
        />
      </ScrollView>
    );
  }

  /* ------------------------------------------------------------ not allowed */
  const refusal = !block
    ? notAllowedMessage('NOT_RETAIL')
    : !line || !entry
      ? 'This item is not part of the order.'
      : !entry.canRequest
        ? notAllowedMessage(entry.requestId ? 'ALREADY_REQUESTED' : (entry.notAllowedReason ?? block.notAllowedReason))
        : null;

  if (refusal || !line || !entry || !block) {
    return (
      <ScrollView
        style={{ backgroundColor: colors.background }}
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.md }}
      >
        {title}
        <Alert tone="warning" title="A replacement cannot be requested" testID="replacement-form-not-allowed">
          {refusal ?? 'A replacement cannot be requested for this item.'}
        </Alert>
        {entry?.requestId ? (
          <Button
            title="View request"
            onPress={() => router.replace(`/account/replacement/${entry.requestId}` as never)}
            testID="replacement-form-open-existing"
          />
        ) : null}
        <Button title="Back to order" variant="secondary" onPress={() => router.back()} testID="replacement-form-back" />
      </ScrollView>
    );
  }

  /* ------------------------------------------------------------ the form */
  const maxQuantity = line.quantity;
  const photoAvailable = block.photoUpload.available && !storageOff;
  const maxPhotos = block.photoUpload.maxPhotos;
  const sendError = create.error as ApiError | null;
  const uploadError = upload.error as ApiError | null;

  const conflict = sendError?.status === 409 ? sendError.message : undefined;
  const quantityServer = serverFieldError(sendError, 'quantity');
  const itemError =
    conflict ?? serverFieldError(sendError, 'itemId') ?? (maxQuantity > 1 ? undefined : quantityServer);
  const quantityError = checked.quantity ?? (maxQuantity > 1 ? quantityServer : undefined);
  const reasonError = checked.reason ?? serverFieldError(sendError, 'reason');
  const descriptionError = checked.description ?? serverFieldError(sendError, 'description');
  const photosError = serverFieldError(sendError, 'evidence', { prefix: true });
  const shownByField = Boolean(itemError || quantityServer || reasonError || descriptionError || photosError);
  const generalError = sendError && !shownByField ? sendError.message : null;

  const until = windowUntilText(block.windowEndsAt);

  const addPhoto = (file: Parameters<typeof upload.mutate>[0]) => {
    upload.mutate(file, {
      onSuccess: (evidence) => setPhotos((current) => [...current, ...evidence].slice(0, maxPhotos)),
      onError: (error) => {
        // Storage switched off on this deployment: the form carries on without photos.
        if (isPhotoStorageOff(error)) setStorageOff(true);
      },
    });
  };

  const submit = () => {
    if (create.isPending || upload.isPending) return;
    const problems = validateRequestForm({ reason, description, quantity, maxQuantity });
    setChecked(problems);
    if (Object.keys(problems).length > 0) return;

    create.mutate(
      {
        orderId: detail.id,
        itemId: line.id,
        quantity,
        reason,
        description: description.trim(),
        evidence: photos.map((photo) => photo.publicId),
      },
      { onSuccess: (result) => setCreatedId(result.replacement.id) },
    );
  };

  return (
    <KeyboardScreen style={{ flex: 1, backgroundColor: colors.background }}>
      {title}
      <ScrollView
        contentContainerStyle={{ padding: spacing.lg, gap: spacing.lg }}
        keyboardShouldPersistTaps="handled"
        testID="replacement-form"
      >
        <Card style={{ gap: spacing.sm }} testID="replacement-item">
          <AppText variant="overline" color={colors.muted} style={{ textTransform: 'uppercase' }}>
            Item
          </AppText>
          <Row gap={spacing.md} align="flex-start">
            <LineThumb uri={line.image} size={56} />
            <View style={{ flex: 1, minWidth: 0, gap: 2 }}>
              <AppText variant="smallStrong">{line.name}</AppText>
              <AppText variant="caption" color={colors.muted}>
                Order {detail.orderNumber} · {line.quantity} ordered
              </AppText>
            </View>
          </Row>
          {until ? (
            <AppText variant="caption" color={colors.muted} testID="replacement-form-window">
              {until}
            </AppText>
          ) : null}
          {itemError ? (
            <AppText variant="caption" color={colors.danger} testID="replacement-item-error">
              {itemError}
            </AppText>
          ) : null}
        </Card>

        <View style={{ gap: spacing.md }}>
          {maxQuantity > 1 ? (
            <Select
              label="Quantity"
              value={String(quantity)}
              options={Array.from({ length: maxQuantity }, (_, index) => ({
                value: String(index + 1),
                label: String(index + 1),
              }))}
              onChange={(value) => {
                setQuantity(Number(value));
                setChecked((current) => ({ ...current, quantity: undefined }));
              }}
              hint={`How many of the ${maxQuantity} delivered need replacing.`}
              error={quantityError}
              testID="replacement-quantity"
            />
          ) : null}

          <Select
            label="Reason"
            value={reason}
            placeholder="Choose a reason"
            options={REPLACEMENT_REASON_OPTIONS}
            onChange={(value) => {
              setReason(value);
              setChecked((current) => ({ ...current, reason: undefined }));
            }}
            error={reasonError}
            testID="replacement-reason"
          />

          <Input
            label="Description"
            value={description}
            onChangeText={(value) => {
              setDescription(value);
              setChecked((current) => ({ ...current, description: undefined }));
            }}
            multiline
            maxLength={LIMITS.descriptionMax}
            placeholder="What is wrong with the item?"
            hint={`Required. ${LIMITS.descriptionMin} to ${LIMITS.descriptionMax} characters.`}
            error={descriptionError}
            testID="replacement-description"
          />
        </View>

        <Card style={{ gap: spacing.sm }} testID="replacement-photos-field">
          <AppText variant="smallStrong">Photos</AppText>
          {photoAvailable ? (
            <>
              <AppText variant="caption" color={colors.muted}>
                {`Optional. Up to ${maxPhotos} photos of the problem.`}
              </AppText>
              {photos.length > 0 ? (
                <Row gap={spacing.sm} style={{ flexWrap: 'wrap' }}>
                  {photos.map((photo, index) => (
                    <View key={photo.publicId} style={{ gap: spacing.xs, alignItems: 'center' }}>
                      {photo.url ? (
                        <Image
                          source={{ uri: photo.url }}
                          style={{ width: 72, height: 72, borderRadius: radius.md }}
                          contentFit="cover"
                          accessibilityLabel={`Photo ${index + 1}`}
                        />
                      ) : (
                        <View
                          style={{
                            width: 72,
                            height: 72,
                            borderRadius: radius.md,
                            backgroundColor: colors.surfaceMuted,
                            alignItems: 'center',
                            justifyContent: 'center',
                          }}
                        >
                          <AppText variant="caption" color={colors.muted}>
                            {`Photo ${index + 1}`}
                          </AppText>
                        </View>
                      )}
                      <Button
                        title="Remove"
                        variant="ghost"
                        size="sm"
                        fullWidth={false}
                        onPress={() =>
                          setPhotos((current) => current.filter((item) => item.publicId !== photo.publicId))
                        }
                        testID={`replacement-photo-remove-${index}`}
                      />
                    </View>
                  ))}
                </Row>
              ) : null}
              {photos.length < maxPhotos ? (
                <SellerImagePicker
                  onPicked={addPhoto}
                  loading={upload.isPending}
                  disabled={create.isPending}
                  libraryLabel="Add a photo"
                  cameraLabel="Take a photo"
                  testID="replacement-photos"
                />
              ) : null}
              {uploadError && !isPhotoStorageOff(uploadError) ? (
                <Alert tone="danger" testID="replacement-photos-error">
                  {serverFieldError(uploadError, 'photos') ?? uploadError.message}
                </Alert>
              ) : null}
            </>
          ) : (
            <Alert tone="info" testID="replacement-photos-unavailable">
              {REPLACEMENT_COPY.photosUnavailable}
            </Alert>
          )}
          {photosError ? (
            <AppText variant="caption" color={colors.danger} testID="replacement-photos-server-error">
              {photosError}
            </AppText>
          ) : null}
        </Card>

        <View style={{ gap: spacing.xs }}>
          <AppText variant="caption" color={colors.muted}>
            The seller reviews every request. Sending one is not an automatic approval.
          </AppText>
          <Pressable
            onPress={() => router.push('/legal/return-replacement-policy' as never)}
            accessibilityRole="link"
            hitSlop={8}
            testID="replacement-policy-link"
          >
            <AppText variant="smallStrong" color={colors.primary}>
              {REPLACEMENT_COPY.policyLink}
            </AppText>
          </Pressable>
        </View>

        {generalError ? (
          <Alert tone="danger" testID="replacement-form-error">
            {generalError}
          </Alert>
        ) : null}

        <Button
          title={REPLACEMENT_COPY.submit}
          onPress={submit}
          loading={create.isPending}
          disabled={upload.isPending}
          testID="replacement-submit"
        />
      </ScrollView>
    </KeyboardScreen>
  );
}
