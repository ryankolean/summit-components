import { describe, expect, it } from "vitest";
import { contrast, findSubject, palette, placeTitle, type Box, type Rgb } from "@summit/photo-theme";

// Every test image is generated here. The repo is public, so it holds no photograph.
type Paint = (x: number, y: number, u: number, v: number) => readonly [number, number, number];

interface TestImage {
  name: string;
  width: number;
  height: number;
  pixels: Uint8ClampedArray;
  /** The true subject rectangle in shares of the picture, when the image has one. */
  figure?: Box;
}

// mulberry32: a seeded generator, so the noise is the same on every run.
function seeded(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function image(name: string, width: number, height: number, paint: Paint, figure?: Box): TestImage {
  const pixels = new Uint8ClampedArray(width * height * 4);
  for (let y = 0; y < height; y++) {
    for (let x = 0; x < width; x++) {
      const [r, g, b] = paint(x, y, (x + 0.5) / width, (y + 0.5) / height);
      pixels.set([r, g, b, 255], (y * width + x) * 4);
    }
  }
  return figure ? { name, width, height, pixels, figure } : { name, width, height, pixels };
}

// A pale sky over a sand-colored ground, with a small dark red figure standing in it.
function scene(name: string, width: number, height: number, cx: number, seed: number): TestImage {
  const rand = seeded(seed);
  const figure: Box = { x0: cx - 0.05, y0: 0.4, x1: cx + 0.05, y1: 0.76 };
  return image(
    name,
    width,
    height,
    (_x, _y, u, v) => {
      const n = (rand() - 0.5) * 6;
      if (u >= figure.x0 && u < figure.x1 && v >= figure.y0 && v < figure.y1) return [150 + n, 30 + n, 40 + n];
      if (v < 0.62) return [170 + 40 * v + n, 195 + 30 * v + n, 225 + n];
      return [196 + n, 178 + n, 140 + n];
    },
    figure,
  );
}

const W = 96;
const H = 64;

function buildImages(): TestImage[] {
  const rand = seeded(640);
  const grain = (amount: number): number => (rand() - 0.5) * amount;
  return [
    image("dark", W, H, (_x, _y, u, v) => [12 + 18 * v + grain(8), 14 + 20 * v + grain(8), 24 + 30 * u + grain(8)]),
    image("light", W, H, (_x, _y, u, v) => [250 - 14 * v + grain(6), 244 - 18 * v + grain(6), 232 - 20 * u + grain(6)]),
    image("gray", W, H, () => {
      const g = 128 + grain(8);
      return [g, g, g];
    }),
    image("single color", W, H, () => [70, 130, 180]),
    image("strong color", W, H, (_x, _y, u, v) => [235 - 40 * v + grain(6), 40 + 70 * u + grain(6), 20 + grain(6)]),
    image("split light and dark", W, H, (_x, _y, u) => (u < 0.5 ? [236 + grain(6), 232 + grain(6), 224 + grain(6)] : [22 + grain(6), 20 + grain(6), 28 + grain(6)])),
    scene("subject left", W, H, 0.22, 11),
    scene("subject center", W, H, 0.5, 12),
    scene("subject right", W, H, 0.78, 13),
    image("tall", 48, 96, (_x, _y, u, v) => [60 + 150 * v + grain(8), 90 + 60 * u + grain(8), 140 - 80 * v + grain(8)]),
    image("wide", 160, 48, (_x, _y, u, v) => [200 - 150 * u + grain(8), 120 + 60 * v + grain(8), 80 + 120 * u + grain(8)]),
    image("noise", W, H, () => [rand() * 255, rand() * 255, rand() * 255]),
    // A large gray sky with a small red patch (under 3 percent of the picture).
    image("small accent", W, H, (_x, _y, u, v) =>
      u > 0.44 && u < 0.56 && v > 0.55 && v < 0.78 ? [200 + grain(6), 28 + grain(6), 36 + grain(6)] : [150 + 30 * v + grain(5), 152 + 30 * v + grain(5), 156 + 30 * v + grain(5)],
    ),
    image("one pixel", 1, 1, () => [90, 60, 200]),
  ];
}

const images = buildImages();
const subjects = images.filter((i) => i.figure);

// An independent WCAG check, so the tests do not lean on the package's own math.
const channel = (v: number): number => {
  const c = v / 255;
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
};
const lum = (c: readonly number[]): number => 0.2126 * channel(c[0] ?? 0) + 0.7152 * channel(c[1] ?? 0) + 0.0722 * channel(c[2] ?? 0);
const wcag = (a: readonly number[], b: readonly number[]): number => {
  const la = lum(a);
  const lb = lum(b);
  return (Math.max(la, lb) + 0.05) / (Math.min(la, lb) + 0.05);
};

const overlaps = (a: Box, b: Box): boolean => a.x0 < b.x1 && b.x0 < a.x1 && a.y0 < b.y1 && b.y0 < a.y1;

// The 4th and 96th percentile colors by brightness under a box, found the plain way.
function percentiles(img: TestImage, box: Box): { low: number[]; high: number[] } {
  const under: number[][] = [];
  for (let y = 0; y < img.height; y++) {
    for (let x = 0; x < img.width; x++) {
      const inRows = y >= Math.floor(box.y0 * img.height) && y < box.y1 * img.height;
      const inCols = x >= Math.floor(box.x0 * img.width) && x < box.x1 * img.width;
      if (inRows && inCols) under.push(Array.from(img.pixels.slice((y * img.width + x) * 4, (y * img.width + x) * 4 + 3)));
    }
  }
  under.sort((p, q) => lum(p) - lum(q));
  return { low: under[Math.floor(under.length * 0.04)] ?? [], high: under[Math.floor(under.length * 0.96)] ?? [] };
}

const veiled = (c: readonly number[], veil: Rgb, strength: number): number[] =>
  [0, 1, 2].map((k) => (c[k] ?? 0) * (1 - strength) + (veil[k] ?? 0) * strength);

describe("generated test images", () => {
  it("covers at least 12 images, including every kind the package must handle", () => {
    expect(images.length).toBeGreaterThanOrEqual(12);
    expect(images.map((i) => i.name)).toEqual(
      expect.arrayContaining(["dark", "light", "gray", "single color", "strong color", "split light and dark", "subject left", "subject center", "subject right", "tall", "wide", "noise"]),
    );
    expect(subjects).toHaveLength(3);
  });
});

describe.each(images)("$name", (img) => {
  it("does not throw and leaves the pixels untouched", () => {
    const before = img.pixels.slice();
    expect(() => palette(img.pixels)).not.toThrow();
    expect(() => findSubject(img.pixels, img.width, img.height)).not.toThrow();
    expect(() => placeTitle(img.pixels, img.width, img.height, {})).not.toThrow();
    expect(() => placeTitle(img.pixels, img.width, img.height, { narrow: true })).not.toThrow();
    expect(img.pixels).toEqual(before);
  });

  it("palette: body text and muted text reach 4.5 to 1 on the page background", () => {
    const p = palette(img.pixels);
    expect(wcag(p.text, p.background)).toBeGreaterThanOrEqual(4.5);
    expect(wcag(p.muted, p.background)).toBeGreaterThanOrEqual(4.5);
  });

  it("palette: white on the accent reaches 4.5 to 1", () => {
    const p = palette(img.pixels);
    expect(p.onAccent).toEqual([255, 255, 255]);
    expect(wcag([255, 255, 255], p.accent)).toBeGreaterThanOrEqual(4.5);
    expect(wcag(p.onAccent, p.accent)).toBeGreaterThanOrEqual(4.5);
  });

  it("palette: the accent and the dark section are readable too, and every color is a whole 8-bit value", () => {
    const p = palette(img.pixels);
    expect(wcag(p.accent, p.background)).toBeGreaterThanOrEqual(4.5);
    expect(wcag(p.onDeep, p.deep)).toBeGreaterThanOrEqual(4.5);
    for (const color of Object.values(p)) {
      expect(color).toHaveLength(3);
      for (const v of color) {
        expect(Number.isInteger(v)).toBe(true);
        expect(v).toBeGreaterThanOrEqual(0);
        expect(v).toBeLessThanOrEqual(255);
      }
    }
  });

  it("findSubject: returns a point and a box inside the picture", () => {
    const s = findSubject(img.pixels, img.width, img.height);
    for (const v of [s.x, s.y, s.box.x0, s.box.y0, s.box.x1, s.box.y1]) {
      expect(v).toBeGreaterThanOrEqual(0);
      expect(v).toBeLessThanOrEqual(1);
    }
    expect(s.box.x1).toBeGreaterThan(s.box.x0);
    expect(s.box.y1).toBeGreaterThan(s.box.y0);
  });

  it.each([
    ["default options", {}],
    ["a narrow screen", { narrow: true }],
    ["a small title", { titleWidth: 0.3, titleHeight: 0.25 }],
  ])("placeTitle with %s: title text reaches 4.5 to 1 against the 4th and 96th percentile brightness under it, after the veil", (_label, options) => {
    const t = placeTitle(img.pixels, img.width, img.height, options);
    expect(t.veilStrength).toBeGreaterThanOrEqual(0);
    expect(t.veilStrength).toBeLessThanOrEqual(0.9);
    const { low, high } = percentiles(img, t.box);
    expect(lum(t.low)).toBeCloseTo(lum(low), 10);
    expect(lum(t.high)).toBeCloseTo(lum(high), 10);
    expect(wcag(t.text, veiled(low, t.veil, t.veilStrength))).toBeGreaterThanOrEqual(4.5);
    expect(wcag(t.text, veiled(high, t.veil, t.veilStrength))).toBeGreaterThanOrEqual(4.5);
  });

  it("gives the same answer every time", () => {
    expect(palette(img.pixels)).toEqual(palette(img.pixels));
    expect(placeTitle(img.pixels, img.width, img.height, {})).toEqual(placeTitle(img.pixels, img.width, img.height, {}));
  });
});

describe.each(subjects)("$name: a clear subject", (img) => {
  const figure = img.figure as Box;
  const options = { titleWidth: 0.3, titleHeight: 0.25 };

  it("findSubject lands within 15 percent of the image width of the true center", () => {
    const s = findSubject(img.pixels, img.width, img.height);
    const trueX = (figure.x0 + figure.x1) / 2;
    const trueY = (figure.y0 + figure.y1) / 2;
    expect(Math.abs(s.x - trueX)).toBeLessThanOrEqual(0.15);
    expect(Math.abs(s.y - trueY)).toBeLessThanOrEqual(0.15);
  });

  it("placeTitle returns a box that does not overlap the subject when a free corner exists", () => {
    // The corners the package may choose from, for this title size.
    const corners: Box[] = [0.1, 0.95 - options.titleHeight].flatMap((y0) =>
      [0.05, 0.95 - options.titleWidth].map((x0) => ({ x0, y0, x1: x0 + options.titleWidth, y1: y0 + options.titleHeight })),
    );
    expect(corners.some((c) => !overlaps(c, figure))).toBe(true);

    const t = placeTitle(img.pixels, img.width, img.height, options);
    expect(overlaps(t.box, figure)).toBe(false);
    expect(overlaps(t.box, t.subject.box)).toBe(false);
    expect(t.subject).toEqual(findSubject(img.pixels, img.width, img.height));
  });
});

describe("rules", () => {
  const byName = (name: string): TestImage => images.find((i) => i.name === name) as TestImage;

  it("a small red patch beats a large gray sky for the accent", () => {
    const [r, g, b] = palette(byName("small accent").pixels).accent;
    expect(r).toBeGreaterThan(g * 2);
    expect(r).toBeGreaterThan(b * 2);
  });

  it("the page background is a very light tint and the dark section is dark", () => {
    for (const img of images) {
      const p = palette(img.pixels);
      expect(lum(p.background)).toBeGreaterThan(0.8);
      expect(lum(p.deep)).toBeLessThan(0.1);
    }
  });

  it("prefers light text on a dark photo and dark text on a light one", () => {
    const dark = byName("dark");
    const light = byName("light");
    expect(placeTitle(dark.pixels, dark.width, dark.height, {}).tone).toBe("light");
    expect(placeTitle(light.pixels, light.width, light.height, {}).tone).toBe("dark");
  });

  it("tries only the left column on a narrow screen", () => {
    for (const img of images) expect(placeTitle(img.pixels, img.width, img.height, { narrow: true }).x).toBe("left");
  });

  it("a flat picture puts the subject in the middle", () => {
    const flat = byName("single color");
    expect(findSubject(flat.pixels, flat.width, flat.height).x).toBe(0.5);
  });

  it("passes contrast for a saturated picture of every hue", () => {
    for (let hue = 0; hue < 360; hue += 15) {
      const k = (n: number): number => {
        const t = (n + hue / 60) % 6;
        return 255 * (1 - Math.max(0, Math.min(t, 4 - t, 1)));
      };
      const p = palette(image(`hue ${hue}`, 16, 16, () => [k(5), k(3), k(1)]).pixels);
      expect(wcag(p.text, p.background)).toBeGreaterThanOrEqual(4.5);
      expect(wcag(p.muted, p.background)).toBeGreaterThanOrEqual(4.5);
      expect(wcag(p.onAccent, p.accent)).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("contrast() matches the WCAG formula", () => {
    expect(contrast([0, 0, 0], [255, 255, 255])).toBeCloseTo(21, 5);
    expect(contrast([118, 118, 118], [255, 255, 255])).toBeCloseTo(wcag([118, 118, 118], [255, 255, 255]), 10);
  });

  it("accepts a plain array and rejects pixels that do not match the size", () => {
    const small = byName("tall");
    expect(palette(Array.from(small.pixels))).toEqual(palette(small.pixels));
    expect(() => palette([])).toThrow(RangeError);
    expect(() => findSubject(small.pixels, small.width + 1, small.height)).toThrow(RangeError);
    expect(() => placeTitle(small.pixels, 0, small.height, {})).toThrow(RangeError);
  });
});
