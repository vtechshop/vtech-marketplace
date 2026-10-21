/**
 * ==========================================================================
 *  PINCH TO ZOOM — the arithmetic, apart from the fingers
 * ==========================================================================
 *
 * On the website the full-screen picture is a plain image and "pinching is left
 * to the browser" (`features/catalog/ImageViewer.jsx`): two fingers enlarge it,
 * one finger moves it about while it is enlarged, and pinching back in puts it
 * as it was. A phone app has no browser to leave that to, so this is the same
 * behaviour, worked out here.
 *
 * It is kept apart from the touch handling on purpose: what a pinch of a given
 * size does to a picture is plain arithmetic, and can be checked without a
 * hand. What it CANNOT show is that a real pinch on a real phone reaches this
 * code — only a device shows that.
 */

/** Not smaller than it is shown; not so large that nothing of it is recognisable. */
export const MIN_SCALE = 1;
export const MAX_SCALE = 4;
/** Closer to 1 than this is "not zoomed": a pinch that ends here snaps back. */
const ZOOMED_FROM = 1.02;

export interface Point {
  x: number;
  y: number;
}
export interface Size {
  width: number;
  height: number;
}
export interface Transform {
  scale: number;
  x: number;
  y: number;
}
/** Where a finger is, as a touch event reports it. */
export interface Touch {
  pageX: number;
  pageY: number;
}

export const AT_REST: Transform = { scale: MIN_SCALE, x: 0, y: 0 };

// "+ 0" so that nothing is ever "minus nought": a picture at rest is at 0, 0.
const clamp = (value: number, low: number, high: number) => Math.min(high, Math.max(low, value)) + 0;

/** How far apart the first two fingers are. */
export function touchDistance(touches: readonly Touch[]): number {
  if (touches.length < 2) return 0;
  return Math.hypot(touches[0].pageX - touches[1].pageX, touches[0].pageY - touches[1].pageY);
}

export const clampScale = (scale: number) => clamp(scale, MIN_SCALE, MAX_SCALE);

export const isZoomed = (scale: number) => scale >= ZOOMED_FROM;

/**
 * How far an enlarged picture may be moved: until its own edge reaches the edge
 * of the frame, and no further. At its ordinary size it cannot be moved at all.
 */
export function clampOffset(offset: Point, scale: number, frame: Size): Point {
  const reachX = Math.max(0, (frame.width * (scale - 1)) / 2);
  const reachY = Math.max(0, (frame.height * (scale - 1)) / 2);
  return { x: clamp(offset.x, -reachX, reachX), y: clamp(offset.y, -reachY, reachY) };
}

/**
 * One touch on the picture, from the first finger down to the last finger up.
 *
 * `start`, then any number of `move`s, then `end`; each answers with where the
 * picture should now be. Fingers may be added and taken away part-way through —
 * a pinch that becomes a one-finger drag carries on from where the pinch left
 * the picture, without a jump.
 */
export class ZoomSession {
  private transform: Transform = AT_REST;
  private frame: Size = { width: 0, height: 0 };

  // What the current stretch of the gesture is measured FROM.
  private fingers = 0;
  private fromScale = MIN_SCALE;
  private fromDistance = 0;
  private fromOffset: Point = { x: 0, y: 0 };
  private fromDrag: Point = { x: 0, y: 0 };

  get current(): Transform {
    return this.transform;
  }

  get zoomed(): boolean {
    return isZoomed(this.transform.scale);
  }

  /** Who to tell when the picture becomes enlarged, or stops being. */
  private listener: ((zoomed: boolean) => void) | undefined;
  private told = false;

  listen(listener: ((zoomed: boolean) => void) | undefined): void {
    this.listener = listener;
  }

  /** Tell them — once per change, not once per movement of a finger. */
  announce(): void {
    if (this.zoomed === this.told) return;
    this.told = this.zoomed;
    this.listener?.(this.zoomed);
  }

  /** The room the picture has. Known once it has been laid out. */
  setFrame(frame: Size): void {
    this.frame = frame;
  }

  /** Back to how the picture is first shown. */
  reset(): Transform {
    this.transform = AT_REST;
    this.fingers = 0;
    return this.transform;
  }

  /** Should this touch be the picture's? Two fingers always; one only when enlarged. */
  claims(touches: readonly Touch[]): boolean {
    return touches.length >= 2 || this.zoomed;
  }

  start(touches: readonly Touch[], drag: Point = { x: 0, y: 0 }): Transform {
    this.rebase(touches, drag);
    return this.transform;
  }

  /** `drag` is how far the touch has travelled since it began. */
  move(touches: readonly Touch[], drag: Point): Transform {
    // A finger came or went: measure from here, so nothing jumps.
    if (touches.length !== this.fingers) this.rebase(touches, drag);

    const travelled = { x: drag.x - this.fromDrag.x, y: drag.y - this.fromDrag.y };
    let scale = this.transform.scale;

    if (touches.length >= 2 && this.fromDistance > 0) {
      scale = clampScale(this.fromScale * (touchDistance(touches) / this.fromDistance));
    }

    const offset = clampOffset(
      { x: this.fromOffset.x + travelled.x, y: this.fromOffset.y + travelled.y },
      scale,
      this.frame,
    );
    this.transform = { scale, x: offset.x, y: offset.y };
    return this.transform;
  }

  /** The fingers are up. A picture left barely enlarged goes back to rest. */
  end(): Transform {
    this.fingers = 0;
    if (!this.zoomed) this.transform = AT_REST;
    return this.transform;
  }

  private rebase(touches: readonly Touch[], drag: Point): void {
    this.fingers = touches.length;
    this.fromScale = this.transform.scale;
    this.fromDistance = touchDistance(touches);
    this.fromOffset = { x: this.transform.x, y: this.transform.y };
    this.fromDrag = drag;
  }
}
