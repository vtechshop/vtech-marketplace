import { Image, type ImageErrorEventData, type ImageProps } from 'expo-image';
import { useMemo, useState } from 'react';
import { PixelRatio, useWindowDimensions } from 'react-native';

import { sizedImageUrl } from '../lib/imageSize';

/**
 * expo-image, asked for the picture at the size it is drawn (`lib/imageSize`).
 *
 * `displayWidth` is the widest the picture is drawn, in points — or
 * `screenFraction`, the share of the screen's width it takes (a two-column
 * card is 0.5). The request is that times the screen's pixel density, rounded
 * up to a fixed bucket.
 *
 * IF THE SIZED COPY CANNOT BE LOADED — Cloudinary refusing derived pictures
 * (strict transformations), say — the original URL is tried, once. The page
 * is never left with a broken picture that the original would have filled.
 */
export type SizedImageProps = Omit<ImageProps, 'source'> & {
  uri: string | null | undefined;
} & ({ displayWidth: number; screenFraction?: never } | { screenFraction: number; displayWidth?: never });

export function SizedImage({ uri, displayWidth, screenFraction, onError, ...rest }: SizedImageProps) {
  const { width: screenWidth } = useWindowDimensions();
  const points = displayWidth ?? screenWidth * (screenFraction ?? 1);
  const sized = useMemo(() => sizedImageUrl(uri, points * PixelRatio.get()), [uri, points]);
  const [failed, setFailed] = useState<string | null>(null);

  const showing = failed !== null && failed === sized ? uri : sized;

  const handleError = (event: ImageErrorEventData) => {
    if (typeof sized === 'string' && sized !== uri && failed !== sized) setFailed(sized);
    onError?.(event);
  };

  return <Image {...rest} source={showing ? { uri: showing } : null} onError={handleError} />;
}
