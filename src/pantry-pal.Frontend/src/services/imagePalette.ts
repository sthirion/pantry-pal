import { hslToRgb, rgbToHex, rgbToHsl, type Hsl } from './colorMath';

export interface PixelData {
  /** RGBA, row by row, as `ImageData.data`. */
  readonly data: ArrayLike<number>;
  readonly width: number;
  readonly height: number;
}

/** Reads the pixels of an image, or null when they cannot be read. */
export type PixelReader = (url: string) => Promise<PixelData | null>;

/** Colours taken from one image; every value is `#rrggbb`. */
export interface ImagePalette {
  readonly frameStart: string;
  readonly frameEnd: string;
  /** A vivid colour of the image's dominant hue; `pickAccent` adjusts its lightness for contrast. */
  readonly accent: string;
}

export const SAMPLE_SIZE = 32;
const HUE_BUCKETS = 24;
const MIN_ALPHA = 128;
const MIN_LIGHTNESS = 0.12;
const MAX_LIGHTNESS = 0.92;
const MIN_SATURATION = 0.2;
/** Share of the opaque pixels that must be vivid; below it the image has no colour worth using. */
const MIN_VIVID_SHARE = 0.05;
const MIN_VIVID_PIXELS = 4;
const MIN_REGION_PIXELS = 3;
const BOOST_MIN_SATURATION = 0.55;
const BOOST_MIN_LIGHTNESS = 0.45;
const BOOST_MAX_LIGHTNESS = 0.65;
/** The frame gradient runs at 160deg; this is its direction in screen space (x right, y down). */
const GRADIENT_ANGLE = (160 * Math.PI) / 180;
const GRADIENT_X = Math.sin(GRADIENT_ANGLE);
const GRADIENT_Y = -Math.cos(GRADIENT_ANGLE);
const REGION_SHARE = 1 / 3;

const clamp = (value: number, min: number, max: number): number =>
  Math.min(max, Math.max(min, value));

/** Where a point lies along the gradient, from 0 (start corner) to 1 (end corner). */
function gradientPosition(
  x: number,
  y: number,
  width: number,
  height: number,
): number {
  const along =
    ((x + 0.5) / width) * GRADIENT_X + ((y + 0.5) / height) * GRADIENT_Y;
  return along / (GRADIENT_X + GRADIENT_Y);
}

function dominant(pixels: readonly Hsl[]): Hsl | null {
  if (pixels.length === 0) return null;
  const weight = new Array<number>(HUE_BUCKETS).fill(0);
  const bucketOf = (hue: number): number =>
    Math.floor(hue / (360 / HUE_BUCKETS)) % HUE_BUCKETS;
  for (const pixel of pixels) weight[bucketOf(pixel.h)]! += pixel.s;
  const winner = weight.indexOf(Math.max(...weight));
  const members = pixels.filter((pixel) => bucketOf(pixel.h) === winner);
  // Vector mean, so a bucket straddling red (0/360) averages correctly.
  let sin = 0;
  let cos = 0;
  let saturation = 0;
  let lightness = 0;
  for (const { h, s, l } of members) {
    const radians = (h * Math.PI) / 180;
    sin += Math.sin(radians) * s;
    cos += Math.cos(radians) * s;
    saturation += s;
    lightness += l;
  }
  return {
    h: ((Math.atan2(sin, cos) * 180) / Math.PI + 360) % 360,
    s: saturation / members.length,
    l: lightness / members.length,
  };
}

const liven = (colour: Hsl): string =>
  rgbToHex(
    hslToRgb({
      h: colour.h,
      s: Math.max(colour.s, BOOST_MIN_SATURATION),
      l: clamp(colour.l, BOOST_MIN_LIGHTNESS, BOOST_MAX_LIGHTNESS),
    }),
  );

/**
 * Picks the frame and accent colours from a downscaled image: a hue histogram weighted by
 * saturation over the vivid pixels. Null when the image has too little colour to use.
 */
export function extractPalette({
  data,
  width,
  height,
}: PixelData): ImagePalette | null {
  const all: Hsl[] = [];
  const start: Hsl[] = [];
  const end: Hsl[] = [];
  let opaque = 0;
  for (let y = 0; y < height; y += 1) {
    for (let x = 0; x < width; x += 1) {
      const i = (y * width + x) * 4;
      if (data[i + 3]! < MIN_ALPHA) continue;
      opaque += 1;
      const hsl = rgbToHsl({ r: data[i]!, g: data[i + 1]!, b: data[i + 2]! });
      if (
        hsl.l < MIN_LIGHTNESS ||
        hsl.l > MAX_LIGHTNESS ||
        hsl.s < MIN_SATURATION
      ) {
        continue;
      }
      all.push(hsl);
      const position = gradientPosition(x, y, width, height);
      if (position < REGION_SHARE) start.push(hsl);
      else if (position > 1 - REGION_SHARE) end.push(hsl);
    }
  }
  if (all.length < Math.max(MIN_VIVID_PIXELS, opaque * MIN_VIVID_SHARE)) {
    return null;
  }
  const overall = dominant(all)!;
  const regionColour = (region: readonly Hsl[]): Hsl =>
    (region.length >= MIN_REGION_PIXELS ? dominant(region) : null) ?? overall;
  return {
    frameStart: liven(regionColour(start)),
    frameEnd: liven(regionColour(end)),
    accent: liven({ ...overall, l: 0.5 }),
  };
}

function whenIdle(task: () => void): void {
  if (typeof requestIdleCallback === 'function') {
    requestIdleCallback(() => task());
  } else {
    setTimeout(task, 0);
  }
}

function loadImage(url: string): Promise<HTMLImageElement | null> {
  return new Promise((resolve) => {
    const image = new Image();
    image.onload = () => resolve(image);
    image.onerror = () => resolve(null);
    image.src = url;
  });
}

/**
 * Loads the image, then reads a downscaled copy when the browser is idle. Never rejects. The
 * images are same-origin (or blob URLs), so the canvas is not tainted and no CORS mode is needed.
 */
export const readImagePixels: PixelReader = async (url) => {
  try {
    const image = await loadImage(url);
    if (!image) return null;
    await new Promise<void>((resolve) => whenIdle(resolve));
    const canvas =
      typeof OffscreenCanvas === 'function'
        ? new OffscreenCanvas(SAMPLE_SIZE, SAMPLE_SIZE)
        : Object.assign(document.createElement('canvas'), {
            width: SAMPLE_SIZE,
            height: SAMPLE_SIZE,
          });
    const context = canvas.getContext('2d', { willReadFrequently: true }) as
      | CanvasRenderingContext2D
      | OffscreenCanvasRenderingContext2D
      | null;
    if (!context) return null;
    context.drawImage(image, 0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
    return context.getImageData(0, 0, SAMPLE_SIZE, SAMPLE_SIZE);
  } catch {
    return null;
  }
};
