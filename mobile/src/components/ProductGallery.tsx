import React, { useRef, useState } from 'react';
import {
  Modal,
  Pressable,
  ScrollView,
  StyleSheet,
  View,
  useWindowDimensions,
  type NativeScrollEvent,
  type NativeSyntheticEvent,
} from 'react-native';
import { SizedImage } from './SizedImage';
import { SafeAreaView } from 'react-native-safe-area-context';
import { AppText, colors, radius, spacing, touchTarget } from '../ui';
import { ZoomableImage } from './ZoomableImage';

/**
 * ==========================================================================
 *  A PRODUCT'S PICTURES — `pages/ProductDetail.jsx` gallery + `ImageViewer.jsx`
 * ==========================================================================
 *
 * The pictures in the order the seller put them: swipe between them, see which
 * one of how many this is, jump to one by its thumbnail, and TAP one to open it
 * full-screen — where it can be swiped, stepped through with the arrows (which
 * wrap round, as on the website) and closed.
 *
 * The full-screen view opens on the picture that was tapped, and the page
 * behind it is left on the picture the viewer was closed on, so the two never
 * disagree about where the shopper is.
 *
 * Every picture is shown WHOLE (`contain`), never cropped: a shopper is
 * looking at the product, not at a composition.
 *
 * Full-screen, a picture can be PINCHED LARGER and moved about (`ZoomableImage`)
 * — what the website leaves to the browser. While one is enlarged the pager
 * holds still, so moving the picture does not turn the page; the arrows still
 * step, and stepping, swiping to another picture or closing the viewer puts the
 * picture back as it was.
 */

export interface GalleryImage {
  url: string;
  alt?: string | null;
  publicId?: string | null;
}

const THUMB = 56;

export function ProductGallery({ images, name }: { images: GalleryImage[]; name: string }) {
  const { width } = useWindowDimensions();
  const pager = useRef<ScrollView>(null);
  const viewerPager = useRef<ScrollView>(null);

  const [current, setCurrent] = useState(0);
  const [viewerOpen, setViewerOpen] = useState(false);
  // Is the picture being looked at enlarged? Only it can be.
  const [zoomed, setZoomed] = useState(false);

  const count = images.length;

  /** Which page a horizontal scroll came to rest on. */
  const pageOf = (event: NativeSyntheticEvent<NativeScrollEvent>) =>
    Math.max(0, Math.min(count - 1, Math.round(event.nativeEvent.contentOffset.x / width)));

  const show = (index: number, animated = true) => {
    setCurrent(index);
    pager.current?.scrollTo({ x: index * width, animated });
  };

  const openViewer = (index: number) => {
    setCurrent(index);
    // Always opens at the picture's ordinary size.
    setZoomed(false);
    setViewerOpen(true);
  };

  /** In the viewer: one step, wrapping at either end. */
  const step = (by: number) => {
    const next = (current + by + count) % count;
    // The picture being left goes back to rest (it is no longer `active`), and
    // the pager is free to move again.
    setZoomed(false);
    setCurrent(next);
    viewerPager.current?.scrollTo({ x: next * width, animated: true });
  };

  const closeViewer = () => {
    setZoomed(false);
    setViewerOpen(false);
    // The page is left on the picture the viewer ended on.
    pager.current?.scrollTo({ x: current * width, animated: false });
  };

  const label = (image: GalleryImage, index: number) => image.alt ?? `${name} image ${index + 1}`;

  return (
    <View style={{ backgroundColor: colors.surface }} testID="product-gallery">
      <ScrollView
        ref={pager}
        horizontal
        pagingEnabled
        showsHorizontalScrollIndicator={false}
        onMomentumScrollEnd={(event) => setCurrent(pageOf(event))}
      >
        {images.map((image, index) => (
          <Pressable
            key={image.publicId ?? `${image.url}-${index}`}
            onPress={() => openViewer(index)}
            accessibilityRole="imagebutton"
            accessibilityLabel={label(image, index)}
            accessibilityHint="Opens this picture full-screen"
            testID={`product-image-${index}`}
          >
            <SizedImage
              uri={image.url}
              displayWidth={width}
              style={{ width, height: width, backgroundColor: colors.surface }}
              contentFit="contain"
              transition={150}
              cachePolicy="memory-disk"
            />
          </Pressable>
        ))}
      </ScrollView>

      {count > 1 ? (
        <>
          <View style={styles.position} pointerEvents="none">
            <AppText variant="caption" color={colors.onPrimary} testID="product-image-position">
              {current + 1} / {count}
            </AppText>
          </View>

          <ScrollView
            horizontal
            showsHorizontalScrollIndicator={false}
            contentContainerStyle={styles.thumbs}
            testID="product-thumbnails"
          >
            {images.map((image, index) => {
              const selected = index === current;
              return (
                <Pressable
                  key={image.publicId ?? `${image.url}-thumb-${index}`}
                  onPress={() => show(index)}
                  accessibilityRole="button"
                  accessibilityLabel={`Show picture ${index + 1} of ${count}`}
                  accessibilityState={{ selected }}
                  style={[styles.thumb, selected && styles.thumbSelected]}
                  testID={`product-thumbnail-${index}`}
                >
                  <SizedImage
                    uri={image.url}
                    displayWidth={THUMB}
                    style={{ width: '100%', height: '100%' }}
                    contentFit="contain"
                    cachePolicy="memory-disk"
                    accessibilityElementsHidden
                    importantForAccessibility="no-hide-descendants"
                  />
                </Pressable>
              );
            })}
          </ScrollView>
        </>
      ) : null}

      {/* ------------------------------------------------------------ full screen */}
      <Modal
        visible={viewerOpen}
        animationType="fade"
        onRequestClose={closeViewer}
        statusBarTranslucent
        onShow={() => viewerPager.current?.scrollTo({ x: current * width, animated: false })}
      >
        <SafeAreaView style={styles.viewer} testID="image-viewer">
          <View style={styles.viewerBar}>
            <View style={{ flex: 1, minWidth: 0 }}>
              <AppText variant="smallStrong" numberOfLines={1} accessibilityRole="header">
                {name}
              </AppText>
              {count > 1 ? (
                <AppText variant="caption" color={colors.muted} testID="image-viewer-position">
                  {current + 1} / {count}
                </AppText>
              ) : null}
            </View>
            <Pressable
              onPress={closeViewer}
              hitSlop={8}
              accessibilityRole="button"
              accessibilityLabel="Close full-screen view"
              style={styles.round}
              testID="image-viewer-close"
            >
              <AppText variant="heading" color={colors.inkSoft}>
                ✕
              </AppText>
            </Pressable>
          </View>

          <View style={{ flex: 1 }}>
            <ScrollView
              ref={viewerPager}
              horizontal
              pagingEnabled
              showsHorizontalScrollIndicator={false}
              onMomentumScrollEnd={(event) => setCurrent(pageOf(event))}
              contentOffset={{ x: current * width, y: 0 }}
              // An enlarged picture is moved about with one finger; the pager
              // must not take that for a swipe to the next picture.
              scrollEnabled={!zoomed}
              testID="image-viewer-pager"
            >
              {images.map((image, index) => (
                <View
                  key={image.publicId ?? `${image.url}-full-${index}`}
                  style={{ width, height: '100%', padding: spacing.lg }}
                >
                  <ZoomableImage
                    uri={image.url}
                    label={label(image, index)}
                    active={viewerOpen && index === current}
                    onZoomChange={index === current ? setZoomed : undefined}
                    testID={`image-viewer-image-${index}`}
                  />
                </View>
              ))}
            </ScrollView>

            {count > 1 ? (
              <>
                <Pressable
                  onPress={() => step(-1)}
                  accessibilityRole="button"
                  accessibilityLabel="Previous image"
                  style={[styles.round, styles.stepper, { left: spacing.md }]}
                  testID="image-viewer-previous"
                >
                  <AppText variant="heading" color={colors.ink}>
                    ‹
                  </AppText>
                </Pressable>
                <Pressable
                  onPress={() => step(1)}
                  accessibilityRole="button"
                  accessibilityLabel="Next image"
                  style={[styles.round, styles.stepper, { right: spacing.md }]}
                  testID="image-viewer-next"
                >
                  <AppText variant="heading" color={colors.ink}>
                    ›
                  </AppText>
                </Pressable>
              </>
            ) : null}
          </View>
        </SafeAreaView>
      </Modal>
    </View>
  );
}

const styles = StyleSheet.create({
  position: {
    position: 'absolute',
    top: spacing.md,
    right: spacing.md,
    paddingHorizontal: spacing.sm,
    paddingVertical: 2,
    borderRadius: radius.pill,
    backgroundColor: colors.scrim,
  },
  thumbs: { gap: spacing.sm, paddingHorizontal: spacing.lg, paddingVertical: spacing.md },
  thumb: {
    width: THUMB,
    height: THUMB,
    borderRadius: radius.md,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
    overflow: 'hidden',
  },
  thumbSelected: { borderColor: colors.primary, borderWidth: 2 },
  viewer: { flex: 1, backgroundColor: colors.surface },
  viewerBar: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.sm,
    borderBottomWidth: 1,
    borderBottomColor: colors.border,
  },
  round: {
    width: touchTarget,
    height: touchTarget,
    borderRadius: touchTarget / 2,
    alignItems: 'center',
    justifyContent: 'center',
  },
  stepper: {
    position: 'absolute',
    top: '50%',
    marginTop: -touchTarget / 2,
    borderWidth: 1,
    borderColor: colors.border,
    backgroundColor: colors.surface,
  },
});

export default ProductGallery;
