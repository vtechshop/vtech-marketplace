/**
 * Colour arithmetic for store themes (SaaS S6a). No dependencies.
 *
 *   hex <-> OKLCH   Björn Ottosson's OKLab (the space the website's own
 *                   tokens are written in), so a generated tint keeps its hue
 *                   the way the platform's hand-made scale does.
 *   contrastRatio   WCAG 2.x, from relative luminance.
 */

const clamp01 = (value) => Math.min(1, Math.max(0, value));

/** '#rrggbb' -> [r, g, b] in 0..1, or null. */
export function parseHex(hex) {
  const match = /^#?([0-9a-f]{6})$/i.exec(String(hex ?? '').trim());
  if (!match) return null;
  const n = Number.parseInt(match[1], 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255];
}

export function toHex([r, g, b]) {
  const byte = (value) =>
    Math.round(clamp01(value) * 255)
      .toString(16)
      .padStart(2, '0');
  return `#${byte(r)}${byte(g)}${byte(b)}`;
}

const toLinear = (c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const fromLinear = (c) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);

function linearToOklab([r, g, b]) {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function oklabToLinear([L, a, b]) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** '#rrggbb' -> { l, c, h } (h in degrees), or null. */
export function hexToOklch(hex) {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const [L, a, b] = linearToOklab(rgb.map(toLinear));
  const c = Math.hypot(a, b);
  const h = c < 1e-6 ? 0 : ((Math.atan2(b, a) * 180) / Math.PI + 360) % 360;
  return { l: L, c, h };
}

const inGamut = (rgb) => rgb.every((value) => value >= -1e-4 && value <= 1 + 1e-4);

/**
 * OKLCH -> '#rrggbb'. A colour outside sRGB keeps its lightness and hue and
 * loses chroma until it fits, as a browser maps `oklch()`.
 */
export function oklchToHex({ l, c, h }) {
  const lightness = clamp01(l);
  const angle = (h * Math.PI) / 180;
  const linearFor = (chroma) =>
    oklabToLinear([lightness, chroma * Math.cos(angle), chroma * Math.sin(angle)]);

  let linear = linearFor(c);
  if (!inGamut(linear)) {
    let low = 0;
    let high = c;
    for (let step = 0; step < 24; step += 1) {
      const mid = (low + high) / 2;
      if (inGamut(linearFor(mid))) low = mid;
      else high = mid;
    }
    linear = linearFor(low);
  }
  return toHex(linear.map((value) => fromLinear(clamp01(value))));
}

/** WCAG relative luminance of '#rrggbb'. */
export function relativeLuminance(hex) {
  const rgb = parseHex(hex);
  if (!rgb) return null;
  const [r, g, b] = rgb.map(toLinear);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

/** WCAG contrast ratio of two '#rrggbb' colours (1 to 21), or null. */
export function contrastRatio(first, second) {
  const a = relativeLuminance(first);
  const b = relativeLuminance(second);
  if (a === null || b === null) return null;
  const [light, dark] = a >= b ? [a, b] : [b, a];
  return (light + 0.05) / (dark + 0.05);
}
