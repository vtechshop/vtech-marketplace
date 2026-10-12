import React, { useState } from 'react';
import { View } from 'react-native';
import * as ImagePicker from 'expo-image-picker';
import { Alert, Button, spacing } from '../../ui';
import type { PickedFile } from '../../features/vendor/sellerProfile';

/**
 * ==========================================================================
 *  CHOOSE OR TAKE A PHOTO — the phone's `<input type="file">`
 * ==========================================================================
 *
 * The website's upload forms take a file from the computer. A phone has two
 * places a picture comes from: the photo library, and the camera in the hand —
 * the second being how most people will photograph a product or a certificate.
 *
 * WHAT THE SERVER ACCEPTS (`middleware/upload.js`): JPEG, PNG, WebP, AVIF and
 * GIF, checked against the BYTES and not only the declared type. A type outside
 * that list is refused here with the reason, which saves a slow upload that can
 * only fail. This is feedback, not the validation: the server still checks
 * every upload.
 *
 * Asking for a little compression (`quality`) is deliberate. It makes the
 * picker hand back a JPEG or PNG — never a phone's HEIC, which the server
 * refuses — and helps keep a twelve-megapixel photo under the upload size limit.
 */

const ACCEPTED = ['image/jpeg', 'image/png', 'image/webp', 'image/avif', 'image/gif'];

const BY_EXTENSION: Record<string, string> = {
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  png: 'image/png',
  webp: 'image/webp',
  avif: 'image/avif',
  gif: 'image/gif',
};

const extensionOf = (value: string) => value.split('?')[0].split('.').pop()?.toLowerCase() ?? '';

/** Turn what the picker returned into a file the API client can send, or say why not. */
function toPickedFile(asset: ImagePicker.ImagePickerAsset): { file?: PickedFile; problem?: string } {
  const type = (asset.mimeType ?? BY_EXTENSION[extensionOf(asset.fileName ?? asset.uri)] ?? '').toLowerCase();
  const name =
    asset.fileName ?? `photo-${Date.now()}.${type === 'image/png' ? 'png' : extensionOf(asset.uri) || 'jpg'}`;

  // A 0-byte file cannot be any picture — a download that never finished
  // leaves one behind with the right name and the right type.
  if (asset.fileSize === 0) {
    return {
      problem: `“${name}” is empty (0 bytes), so there is nothing to upload. It may not have finished downloading or saving — get a fresh copy and choose it again.`,
    };
  }

  if (!ACCEPTED.includes(type)) {
    return { problem: 'That file is not a supported image. Upload a JPEG, PNG, WebP, AVIF or GIF.' };
  }

  return { file: { uri: asset.uri, name, type, size: asset.fileSize } };
}

export function SellerImagePicker({
  onPicked,
  disabled = false,
  loading = false,
  libraryLabel = 'Choose a photo',
  cameraLabel = 'Take a photo',
  testID,
}: {
  /** Called with a file that passed the checks above. Not called when the person backs out. */
  onPicked: (file: PickedFile) => void;
  disabled?: boolean;
  /** An upload of the last choice is still going. */
  loading?: boolean;
  libraryLabel?: string;
  cameraLabel?: string;
  testID?: string;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  const handle = (result: ImagePicker.ImagePickerResult) => {
    if (result.canceled || !result.assets?.length) return;
    const { file, problem: refusal } = toPickedFile(result.assets[0]);
    if (refusal) setProblem(refusal);
    else if (file) onPicked(file);
  };

  const run = async (source: 'library' | 'camera') => {
    // The last refusal described that file, not the next one.
    setProblem(null);
    setOpening(true);

    try {
      if (source === 'camera') {
        const permission = await ImagePicker.requestCameraPermissionsAsync();
        if (!permission.granted) {
          setProblem(
            'The camera is not available to this app. Allow camera access in your phone’s settings, or choose a photo instead.',
          );
          return;
        }
        handle(await ImagePicker.launchCameraAsync({ mediaTypes: ['images'], quality: 0.85 }));
        return;
      }

      // The system photo picker hands over only what is chosen, so it needs no permission.
      handle(
        await ImagePicker.launchImageLibraryAsync({
          mediaTypes: ['images'],
          allowsMultipleSelection: false,
          quality: 0.85,
        }),
      );
    } catch {
      setProblem('Your photos could not be opened just now. Please try again.');
    } finally {
      setOpening(false);
    }
  };

  const busy = disabled || loading || opening;

  return (
    <View style={{ gap: spacing.sm }}>
      <Button
        title={libraryLabel}
        variant="secondary"
        onPress={() => void run('library')}
        disabled={busy && !loading}
        loading={loading}
        testID={testID ? `${testID}-library` : undefined}
      />
      <Button
        title={cameraLabel}
        variant="ghost"
        onPress={() => void run('camera')}
        disabled={busy}
        testID={testID ? `${testID}-camera` : undefined}
      />
      {problem ? (
        <Alert tone="danger" testID={testID ? `${testID}-problem` : undefined}>
          {problem}
        </Alert>
      ) : null}
    </View>
  );
}

export default SellerImagePicker;
