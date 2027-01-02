// Photo-led theming: one photo's pixels in, a page palette with guaranteed
// text contrast, the main subject and a safe title position out.
//
// Every function is pure and works on an RGBA array (4 numbers per pixel,
// 0 to 255, row by row, the layout of ImageData.data). Alpha is ignored.
// Nothing here touches the DOM, a canvas or Node, so it runs anywhere.
// Pass a thumbnail (about 64 to 120 px wide), not the full photo.

export type Rgb = readonly [number, number, number];
export type Pixels = ArrayLike<number>;

/** A rectangle in shares of the picture: 0 is the left or top edge, 1 the right or bottom. */
export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
}

export interface Palette {
  /** Page background: a very light tint of the lightest color in the photo. */
  background: Rgb;
  /** Card and panel surface, lighter than the background. */
  surface: Rgb;
  /** Body text. At least 4.5 to 1 on `background`. */
  text: Rgb;
  /** Muted text. At least 4.5 to 1 on `background`. */
  muted: Rgb;
  /** Hairlines and borders. */
  line: Rgb;
  /** Dark sections: the darkest color covering more than 3 percent of the photo. */
  deep: Rgb;
  /** Text on `deep`. */
  onDeep: Rgb;
  /** Buttons and links: the hue with the most color by weight, darkened until it passes. */
  accent: Rgb;
  /** Text on `accent`. Always white, at least 4.5 to 1. */
  onAccent: Rgb;
}

export interface Subject {
  /** Center of the subject, as shares of the width and height. */
  x: number;
  y: number;
  /** The area to keep clear, clamped to the picture. */
  box: Box;
}

export interface TitleOptions {
  /** Title width as a share of the picture width. Default 0.45, or 0.9 when `narrow`. */
  titleWidth?: number;
  /** Title height as a share of the picture height. Default 0.3. */
  titleHeight?: number;
  /** Narrow screen: only the left column is tried. Default false. */
  narrow?: boolean;
}

export interface TitlePlacement {
  x: "left" | "center" | "right";
  y: "top" | "bottom";
  /** Where the title sits. */
  box: Box;
  /** "light" is white text over a dark veil, "dark" is near-black text over a white veil. */
  tone: "light" | "dark";
  /** The title text color. */
  text: Rgb;
  /** The veil color to lay between the photo and the title. */
  veil: Rgb;
  /** Veil opacity, 0 to 0.9: the weakest that makes `text` readable. */
  veilStrength: number;
  /** The 4th and 96th percentile colors by brightness under `box`, before the veil. */
  low: Rgb;
  high: Rgb;
  subject: Subject;
}

const WHITE: Rgb = [255, 255, 255];
const DARK_TEXT: Rgb = [29, 21, 24];
const DARK_VEIL: Rgb = [14, 10, 16];
const CLUSTERS = 6;

const clamp = (v: number, lo: number, hi: number): number => Math.min(hi, Math.max(lo, v));

const toLinear = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};

const toByte = (v: number): number =>
  Math.round(255 * clamp(v <= 0.0031308 ? v * 12.92 : 1.055 * v ** (1 / 2.4) - 0.055, 0, 1));

type Lab = [number, number, number];

function toLab(r: number, g: number, b: number): Lab {
  const lr = toLinear(r);
  const lg = toLinear(g);
  const lb = toLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function toRgb(L: number, a: number, b: number): Rgb {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    toByte(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    toByte(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    toByte(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s),
  ];
}

const lch = (L: number, C: number, h: number): Rgb => toRgb(L, C * Math.cos(h), C * Math.sin(h));

const luminance = (r: number, g: number, b: number): number =>
  0.2126 * toLinear(r) + 0.7152 * toLinear(g) + 0.0722 * toLinear(b);

const ratio = (la: number, lb: number): number => (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);

/** WCAG 2 contrast ratio between two colors, 1 to 21. */
export function contrast(a: Rgb, b: Rgb): number {
  return ratio(luminance(a[0], a[1], a[2]), luminance(b[0], b[1], b[2]));
}

function pixelCount(pixels: Pixels, width?: number, height?: number): number {
  if (width === undefined || height === undefined) {
    const n = Math.floor(pixels.length / 4);
    if (n < 1) throw new RangeError("photo-theme: pixels must hold at least one RGBA pixel");
    return n;
  }
  if (!Number.isInteger(width) || !Number.isInteger(height) || width < 1 || height < 1) {
    throw new RangeError("photo-theme: width and height must be positive whole numbers");
  }
  if (pixels.length < width * height * 4) {
    throw new RangeError(`photo-theme: expected ${width * height * 4} values for ${width} by ${height}, got ${pixels.length}`);
  }
  return width * height;
}

// OKLab for every pixel, flat: L, a, b, L, a, b ...
function labs(pixels: Pixels, n: number): Float64Array {
  const out = new Float64Array(n * 3);
  for (let i = 0; i < n; i++) {
    const p = toLab(pixels[i * 4] ?? 0, pixels[i * 4 + 1] ?? 0, pixels[i * 4 + 2] ?? 0);
    out[i * 3] = p[0];
    out[i * 3 + 1] = p[1];
    out[i * 3 + 2] = p[2];
  }
  return out;
}

/**
 * Six main colors of the photo, then a page palette that always passes the
 * 4.5 to 1 text contrast rule: body and muted text on the background, and
 * white on the accent.
 */
export function palette(pixels: Pixels): Palette {
  const n = pixelCount(pixels);
  const lab = labs(pixels, n);
  const at = (i: number): number => lab[i] ?? 0;

  // k-means in OKLab, seeded from evenly spaced lightness ranks so the result
  // never depends on chance. Color differences count double against lightness.
  const order = Array.from({ length: n }, (_, i) => i).sort((p, q) => at(p * 3) - at(q * 3));
  const centers: Lab[] = [];
  for (let k = 0; k < CLUSTERS; k++) {
    const i = order[Math.floor(((k + 0.5) / CLUSTERS) * n)] ?? 0;
    centers.push([at(i * 3), at(i * 3 + 1), at(i * 3 + 2)]);
  }
  const share = new Float64Array(CLUSTERS);
  for (let pass = 0; pass < 9; pass++) {
    const sums = new Float64Array(CLUSTERS * 4);
    for (let i = 0; i < n; i++) {
      const L = at(i * 3);
      const a = at(i * 3 + 1);
      const b = at(i * 3 + 2);
      let best = 0;
      let min = Infinity;
      centers.forEach((c, k) => {
        const d = (c[0] - L) ** 2 + 4 * ((c[1] - a) ** 2 + (c[2] - b) ** 2);
        if (d < min) {
          min = d;
          best = k;
        }
      });
      sums[best * 4] = (sums[best * 4] ?? 0) + L;
      sums[best * 4 + 1] = (sums[best * 4 + 1] ?? 0) + a;
      sums[best * 4 + 2] = (sums[best * 4 + 2] ?? 0) + b;
      sums[best * 4 + 3] = (sums[best * 4 + 3] ?? 0) + 1;
    }
    centers.forEach((c, k) => {
      const count = sums[k * 4 + 3] ?? 0;
      share[k] = count / n;
      if (!count) return;
      c[0] = (sums[k * 4] ?? 0) / count;
      c[1] = (sums[k * 4 + 1] ?? 0) / count;
      c[2] = (sums[k * 4 + 2] ?? 0) / count;
    });
  }

  const hue = (c: Lab): number => Math.atan2(c[2], c[1]);
  const chroma = (c: Lab): number => Math.hypot(c[1], c[2]);

  // The accent is the hue with the most color by weight: chroma cubed, so a
  // small red dress can beat a large gray sky. Hues are pooled in 12 bins.
  const bins = new Float64Array(12 * 3);
  for (let i = 0; i < n; i++) {
    const a = at(i * 3 + 1);
    const b = at(i * 3 + 2);
    const c = Math.hypot(a, b);
    if (c < 0.05 || at(i * 3) < 0.18) continue;
    const bin = ((Math.round((Math.atan2(b, a) * 6) / Math.PI) % 12) + 12) % 12;
    bins[bin * 3] = (bins[bin * 3] ?? 0) + c * c * c;
    bins[bin * 3 + 1] = (bins[bin * 3 + 1] ?? 0) + a;
    bins[bin * 3 + 2] = (bins[bin * 3 + 2] ?? 0) + b;
  }
  let top = -1;
  for (let k = 0; k < 12; k++) if ((bins[k * 3] ?? 0) > (top < 0 ? 0 : (bins[top * 3] ?? 0))) top = k;

  let big: Lab = [0.5, 0, 0];
  let light: Lab = [0, 0, 0];
  let dark: Lab = [2, 0, 0];
  let bigWeight = -1;
  centers.forEach((c, k) => {
    const portion = share[k] ?? 0;
    if (!portion) return;
    const weight = portion * (0.02 + chroma(c));
    if (weight > bigWeight) {
      bigWeight = weight;
      big = c;
    }
    if (c[0] > light[0]) light = c;
    if (portion > 0.03 && c[0] < dark[0]) dark = c;
  });

  const accentHue = top < 0 ? hue(big) : Math.atan2(bins[top * 3 + 2] ?? 0, bins[top * 3 + 1] ?? 0);
  const lightHue = chroma(light) > 0.012 ? hue(light) : hue(big);
  const darkHue = chroma(dark) > 0.015 ? hue(dark) : hue(big);

  const background = lch(0.962, clamp(chroma(light) * 0.38, 0.006, 0.028), lightHue);

  // Darken in small steps until the color passes, with headroom over 4.5.
  const darken = (from: number, C: number, h: number, passes: (c: Rgb) => boolean): Rgb => {
    let L = from;
    let color = lch(L, C, h);
    while (!passes(color) && L > 0.1) {
      L -= 0.01;
      color = lch(L, C, h);
    }
    return color;
  };

  return {
    background,
    surface: lch(0.988, 0.006, lightHue),
    text: darken(0.235, 0.022, darkHue, (c) => contrast(c, background) >= 4.8),
    muted: darken(0.52, 0.03, darkHue, (c) => contrast(c, background) >= 4.8),
    line: lch(0.855, 0.028, lightHue),
    deep: lch(0.275, clamp(chroma(dark) * 0.9, 0.018, 0.07), darkHue),
    onDeep: lch(0.97, 0.014, lightHue),
    accent: darken(0.56, 0.135, accentHue, (c) => contrast(c, background) >= 4.7 && contrast(WHITE, c) >= 4.7),
    onAccent: WHITE,
  };
}

interface Reading {
  lab: Float64Array;
  edges: Float32Array;
  subject: Subject;
}

// Where the eye goes (the subject) and where the picture is busy (edge detail).
function read(pixels: Pixels, w: number, h: number): Reading {
  const n = pixelCount(pixels, w, h);
  const lab = labs(pixels, n);
  const at = (i: number): number => lab[i] ?? 0;

  const edges = new Float32Array(n);
  for (let y = 1; y < h - 1; y++) {
    for (let x = 1; x < w - 1; x++) {
      const i = y * w + x;
      edges[i] =
        Math.abs(at((i + 1) * 3) - at((i - 1) * 3)) + Math.abs(at((i + w) * 3) - at((i - w) * 3)) * 0.6;
    }
  }

  // Salience: how far each pixel is from the median color of its row, with
  // color counted double and the middle of the picture favored.
  const salience = new Float32Array(n);
  const row = new Float64Array(w);
  const median: Lab = [0, 0, 0];
  for (let y = 0; y < h; y++) {
    for (let k = 0; k < 3; k++) {
      for (let x = 0; x < w; x++) row[x] = at((y * w + x) * 3 + k);
      row.sort();
      median[k] = row[w >> 1] ?? 0;
    }
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 3;
      const off = Math.abs(x / w - 0.5) * 2;
      const far = Math.hypot(at(i) - median[0], 2 * (at(i + 1) - median[1]), 2 * (at(i + 2) - median[2]));
      salience[y * w + x] = Math.min(0.35, far * (1 - 0.75 * off * off));
    }
  }
  const sal = (x: number, y: number): number => salience[y * w + x] ?? 0;

  // Slide a box of about 16 by 40 percent and keep the strongest. Salient
  // pixels just outside the box count against it, so a wide band loses to a figure.
  const bw = Math.max(1, Math.round(w * 0.16));
  const bh = Math.max(1, Math.round(h * 0.4));
  let best = 0;
  let fx = 0.5;
  let fy = 0.55;
  for (let y = Math.round(h * 0.1); y + bh < h; y += 2) {
    for (let x = 0; x + bw <= w; x++) {
      let score = 0;
      let flank = 0;
      for (let j = 0; j < bh; j += 2) {
        for (let i = 0; i < bw; i++) score += sal(x + i, y + j) * (1 - Math.abs(i / bw - 0.5));
        flank += sal(Math.max(0, x - 3), y + j) + sal(Math.min(w - 1, x + bw + 2), y + j);
      }
      score -= flank * bw * 0.14;
      if (score > best) {
        best = score;
        fx = (x + bw / 2) / w;
        fy = (y + bh / 2) / h;
      }
    }
  }

  return {
    lab,
    edges,
    subject: {
      x: fx,
      y: fy,
      box: { x0: clamp(fx - 0.1, 0, 1), y0: clamp(fy - 0.24, 0, 1), x1: clamp(fx + 0.1, 0, 1), y1: clamp(fy + 0.24, 0, 1) },
    },
  };
}

/**
 * Where the main subject is. Each pixel is compared with the median of its
 * row, the middle is favored, and a box of about 16 by 40 percent of the
 * picture slides to the strongest area. A flat picture returns the center.
 */
export function findSubject(pixels: Pixels, width: number, height: number): Subject {
  return read(pixels, width, height).subject;
}

const mix = (c: Rgb, veil: Rgb, a: number): Rgb => [
  c[0] * (1 - a) + veil[0] * a,
  c[1] * (1 - a) + veil[1] * a,
  c[2] * (1 - a) + veil[2] * a,
];

// The weakest veil, in steps of 0.02, that takes `text` to 4.6 to 1 over `under`.
function veilFor(text: Rgb, under: Rgb, veil: Rgb): number {
  let a = 0;
  while (a < 0.9 && contrast(text, mix(under, veil, a)) < 4.6) a = Math.round((a + 0.02) * 100) / 100;
  return a;
}

/**
 * Where a title can sit without covering the subject, and how to keep it
 * readable there. Top and bottom by left, center and right (left only when
 * `narrow`) are scored by edge detail plus overlap with the subject, and the
 * lowest wins. Text is light or dark by which needs the weaker veil, with
 * light text preferred on dark photos.
 *
 * The returned text color reaches at least 4.5 to 1 against both the 4th and
 * the 96th percentile brightness under the box once the veil is laid over the
 * photo at `veilStrength`.
 */
export function placeTitle(pixels: Pixels, width: number, height: number, options: TitleOptions = {}): TitlePlacement {
  const w = width;
  const h = height;
  const { lab, edges, subject } = read(pixels, w, h);
  const narrow = options.narrow === true;
  const tw = clamp(options.titleWidth ?? (narrow ? 0.9 : 0.45), 0.01, 0.9);
  const th = clamp(options.titleHeight ?? 0.3, 0.01, 0.85);
  const area = Math.max(1e-9, (subject.box.x1 - subject.box.x0) * (subject.box.y1 - subject.box.y0));

  let chosen: { x: TitlePlacement["x"]; y: TitlePlacement["y"]; box: Box; score: number } | undefined;
  for (const y of ["top", "bottom"] as const) {
    for (const x of narrow ? (["left"] as const) : (["left", "center", "right"] as const)) {
      const x0 = x === "left" ? 0.05 : x === "right" ? 0.95 - tw : 0.5 - tw / 2;
      const y0 = y === "top" ? 0.1 : 0.95 - th;
      const box: Box = { x0, y0, x1: x0 + tw, y1: y0 + th };
      let detail = 0;
      let count = 0;
      eachPixel(box, w, h, (i) => {
        detail += edges[i] ?? 0;
        count++;
      });
      const overlap =
        (Math.max(0, Math.min(box.x1, subject.box.x1) - Math.max(box.x0, subject.box.x0)) *
          Math.max(0, Math.min(box.y1, subject.box.y1) - Math.max(box.y0, subject.box.y0))) /
        area;
      const score = detail / Math.max(1, count) + overlap * 0.9 + (x === "center" ? 0.012 : 0) + (y === "bottom" ? 0.004 : 0);
      if (!chosen || score < chosen.score) chosen = { x, y, box, score };
    }
  }
  if (!chosen) throw new Error("photo-theme: no title position");

  // The 4th and 96th percentile by brightness under the title.
  const under: { l: number; i: number }[] = [];
  eachPixel(chosen.box, w, h, (i) => {
    under.push({ l: luminance(pixels[i * 4] ?? 0, pixels[i * 4 + 1] ?? 0, pixels[i * 4 + 2] ?? 0), i });
  });
  under.sort((p, q) => p.l - q.l || p.i - q.i);
  const pick = (f: number): Rgb => {
    const i = under[Math.floor(under.length * f)]?.i ?? 0;
    return [pixels[i * 4] ?? 0, pixels[i * 4 + 1] ?? 0, pixels[i * 4 + 2] ?? 0];
  };
  const low = pick(0.04);
  const high = pick(0.96);

  let mean = 0;
  for (let i = 0; i < w * h; i++) mean += lab[i * 3] ?? 0;
  mean /= w * h;

  // White text is hardest over the bright end, dark text over the dark end.
  const forLight = veilFor(WHITE, high, DARK_VEIL);
  const forDark = veilFor(DARK_TEXT, low, WHITE);
  const tone = forDark < (mean < 0.58 ? forLight * 0.55 : forLight) ? "dark" : "light";

  return {
    x: chosen.x,
    y: chosen.y,
    box: chosen.box,
    tone,
    text: tone === "dark" ? DARK_TEXT : WHITE,
    veil: tone === "dark" ? WHITE : DARK_VEIL,
    veilStrength: tone === "dark" ? forDark : forLight,
    low,
    high,
    subject,
  };
}

// Visits every pixel whose top left corner is inside the box: rows from
// floor(y0 * h) while row < y1 * h, columns the same way. Never empty.
function eachPixel(box: Box, w: number, h: number, visit: (index: number) => void): void {
  const top = clamp(Math.floor(box.y0 * h), 0, h - 1);
  const left = clamp(Math.floor(box.x0 * w), 0, w - 1);
  const bottom = Math.max(top + 1, Math.min(h, Math.ceil(box.y1 * h)));
  const right = Math.max(left + 1, Math.min(w, Math.ceil(box.x1 * w)));
  for (let j = top; j < bottom; j++) for (let i = left; i < right; i++) visit(j * w + i);
}
