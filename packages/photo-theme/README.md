# @summit/photo-theme

Turns the pixels of one lead photo into the three things a photo-led page
needs: a page palette with guaranteed text contrast, where the main subject
is, and where a title can sit without covering it.

Pure functions on RGBA arrays. No runtime dependencies, no DOM, no canvas and
no Node APIs, so the same code runs in a browser, a Worker or a build script.
Decoding the image file is the caller's job.

## Usage

```ts
import { palette, findSubject, placeTitle } from "@summit/photo-theme";

// Draw the photo small and read its pixels. Any source of RGBA values works.
const width = 96;
const height = Math.round((width * img.naturalHeight) / img.naturalWidth);
const canvas = new OffscreenCanvas(width, height);
const ctx = canvas.getContext("2d")!;
ctx.drawImage(img, 0, 0, width, height);
const pixels = ctx.getImageData(0, 0, width, height).data;

const colors = palette(pixels);
const css = (c: readonly number[]) => `rgb(${c.join(" ")})`;
document.documentElement.style.setProperty("--summit-color-bg", css(colors.background));
document.documentElement.style.setProperty("--summit-color-fg", css(colors.text));
document.documentElement.style.setProperty("--summit-color-primary", css(colors.accent));

const subject = findSubject(pixels, width, height);
img.style.objectPosition = `${subject.x * 100}% ${subject.y * 100}%`;

const title = placeTitle(pixels, width, height, { titleWidth: 0.45, titleHeight: 0.3 });
hero.dataset.x = title.x; // "left" | "center" | "right"
hero.dataset.y = title.y; // "top" | "bottom"
heading.style.color = css(title.text);
scrim.style.background = `rgb(${title.veil.join(" ")} / ${title.veilStrength})`;
```

Pass a thumbnail, about 64 to 120 px wide. The answers do not get better with
more pixels and the work grows with the pixel count. Alpha is ignored.

## API

Colors are `[r, g, b]` with whole values from 0 to 255. Positions and boxes are
shares of the picture: 0 is the left or top edge, 1 is the right or bottom.

### `palette(pixels)`

| Key | What it is |
|---|---|
| `background` | Page background: a very light tint of the lightest color in the photo |
| `surface` | Cards and panels, lighter than the background |
| `text` | Body text. At least 4.5 to 1 on `background` |
| `muted` | Muted text. At least 4.5 to 1 on `background` |
| `line` | Hairlines and borders |
| `deep` | Dark sections: the darkest color that covers more than 3 percent of the photo |
| `onDeep` | Text on `deep` |
| `accent` | Buttons and links. At least 4.5 to 1 on `background` |
| `onAccent` | Text on `accent`. Always white, at least 4.5 to 1 |

### `findSubject(pixels, width, height)`

Returns `{ x, y, box }`: the center of the main subject and the area to keep
clear. A flat picture returns the middle.

### `placeTitle(pixels, width, height, options)`

Options, all optional:

| Option | Default | What it is |
|---|---|---|
| `titleWidth` | `0.45` (`0.9` when `narrow`) | Title width as a share of the picture width |
| `titleHeight` | `0.3` | Title height as a share of the picture height |
| `narrow` | `false` | Narrow screen: only the left column is tried |

Returns:

| Key | What it is |
|---|---|
| `x`, `y` | `"left"`, `"center"` or `"right"`, and `"top"` or `"bottom"` |
| `box` | Where the title sits |
| `tone` | `"light"` (white text, dark veil) or `"dark"` (near-black text, white veil) |
| `text` | The title text color |
| `veil`, `veilStrength` | The veil color and its opacity, 0 to 0.9, to lay between the photo and the title |
| `low`, `high` | The 4th and 96th percentile colors by brightness under `box`, before the veil |
| `subject` | The same value `findSubject` returns |

`contrast(a, b)` is exported too: the WCAG 2 contrast ratio between two colors.

## How it decides

- **Palette.** Pixels are clustered into 6 colors in OKLab. The accent is the
  hue with the most color by weight, so a small red dress can beat a large gray
  sky. The accent and the muted text are darkened in small steps until they
  pass the contrast target. The starting cluster centers are spaced evenly by
  lightness, so the same pixels always give the same palette.
- **Subject.** Each pixel is compared with the median color of its row, the
  middle of the picture is favored, and a box of about 16 by 40 percent slides
  to the strongest area.
- **Title.** Top and bottom by left, center and right are scored by edge detail
  plus overlap with the subject, and the lowest score wins. Light or dark text
  is chosen by which needs the weaker veil, with light text preferred on dark
  photos.

## The contrast promise for the title

The text color returned by `placeTitle` reaches at least 4.5 to 1 against both
ends of the photo under the title. Read exactly: take the pixels under `box`
(rows from `floor(y0 * height)` while `row < y1 * height`, columns the same
way), sort them by WCAG relative luminance, and take the 4th and the 96th
percentile colors. Lay the veil over each one at the returned strength,
`color * (1 - veilStrength) + veil * veilStrength` per channel. `text` is at
least 4.5 to 1 against both results. The brightest and darkest 4 percent are
left out so a few stray pixels do not force a heavy veil.

## Not in this package

Decoding image files, face detection, any AI service and any page layout.
Tests use images generated in code. This repo is public and holds no
photograph.
