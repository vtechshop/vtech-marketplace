import React, { useState } from 'react';
import { View } from 'react-native';
import * as DocumentPicker from 'expo-document-picker';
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
/**
 * Optional narrowing for one use: invoice artwork is PNG/JPEG only, within a
 * size limit. Without it, every type the server accepts for photos is allowed,
 * exactly as before.
 */
export interface PickerRules {
  accept?: readonly string[];
  maxBytes?: number;
  /** How the refusal names the accepted types and limit, e.g. "PNG or JPEG", "2 MB". */
  acceptLabel?: string;
  limitLabel?: string;
}

function toPickedFile(
  asset: ImagePicker.ImagePickerAsset,
  rules: PickerRules = {},
): { file?: PickedFile; problem?: string } {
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

  if (rules.accept && !rules.accept.includes(type)) {
    return { problem: `That file is not a ${rules.acceptLabel ?? 'supported'} image.` };
  }

  if (rules.maxBytes && asset.fileSize && asset.fileSize > rules.maxBytes) {
    return { problem: `That image is too large. Choose one of ${rules.limitLabel ?? 'a smaller size'} or less.` };
  }

  return { file: { uri: asset.uri, name, type, size: asset.fileSize } };
}

/**
 * A PDF, as the phone's file chooser hands it over — `toPickedFile`'s sibling.
 *
 * The website's upload form takes `application/pdf` beside the image types, and
 * so does the server (`middleware/upload.js`: a verification document may be
 * any accepted image, or a PDF). This is the check made HERE, to say something
 * useful before a request is spent; the server still reads the file's own first
 * bytes and its size, and refuses what it does not accept. Nothing here stands
 * in for that.
 */
export function toPickedPdf(asset: {
  uri: string;
  name?: string | null;
  mimeType?: string | null;
  size?: number | null;
}): { file?: PickedFile; problem?: string } {
  const name = asset.name ?? `document-${Date.now()}.pdf`;
  const isPdf =
    (asset.mimeType ?? '').toLowerCase() === 'application/pdf' ||
    (!asset.mimeType && extensionOf(name) === 'pdf');

  if (asset.size === 0) {
    return {
      problem: `“${name}” is empty (0 bytes), so there is nothing to upload. It may not have finished downloading or saving — get a fresh copy and choose it again.`,
    };
  }

  if (!isPdf) {
    return { problem: 'That file is not a PDF. Choose a PDF, or upload a photo of the document instead.' };
  }

  return { file: { uri: asset.uri, name, type: 'application/pdf', size: asset.size ?? undefined } };
}

export function SellerImagePicker({
  onPicked,
  disabled = false,
  loading = false,
  libraryLabel = 'Choose a photo',
  cameraLabel = 'Take a photo',
  pdfLabel,
  rules,
  testID,
}: {
  /** Called with a file that passed the checks above. Not called when the person backs out. */
  onPicked: (file: PickedFile) => void;
  /** Narrower types and a size limit for this use. See `PickerRules`. */
  rules?: PickerRules;
  disabled?: boolean;
  /** An upload of the last choice is still going. */
  loading?: boolean;
  libraryLabel?: string;
  cameraLabel?: string;
  /**
   * Offer a PDF as well, under this label. Only where the server takes one: a
   * seller's verification documents. Product pictures are pictures, and this
   * is left out there.
   */
  pdfLabel?: string;
  testID?: string;
}) {
  const [problem, setProblem] = useState<string | null>(null);
  const [opening, setOpening] = useState(false);

  const handle = (result: ImagePicker.ImagePickerResult) => {
    if (result.canceled || !result.assets?.length) return;
    const { file, problem: refusal } = toPickedFile(result.assets[0], rules);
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

  const choosePdf = async () => {
    setProblem(null);
    setOpening(true);

    try {
      // The system file chooser, showing PDFs only. It hands over just the file
      // that is chosen, copied to where the app can read it for the upload.
      const result = await DocumentPicker.getDocumentAsync({
        type: 'application/pdf',
        multiple: false,
        copyToCacheDirectory: true,
      });
      // Backing out of the chooser is not an error: nothing was chosen.
      if (result.canceled || !result.assets?.length) return;

      const { file, problem: refusal } = toPickedPdf(result.assets[0]);
      if (refusal) setProblem(refusal);
      else if (file) onPicked(file);
    } catch {
      setProblem('Your files could not be opened just now. Please try again.');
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
      {pdfLabel ? (
        <Button
          title={pdfLabel}
          variant="ghost"
          onPress={() => void choosePdf()}
          disabled={busy}
          testID={testID ? `${testID}-pdf` : undefined}
        />
      ) : null}
      {problem ? (
        <Alert tone="danger" testID={testID ? `${testID}-problem` : undefined}>
          {problem}
        </Alert>
      ) : null}
    </View>
  );
}

export default SellerImagePicker;
