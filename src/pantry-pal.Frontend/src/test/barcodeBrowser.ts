import { vi } from 'vitest';

/** Camera, decoder and photo fakes for the barcode scanner: jsdom has none of these browser APIs. */
export function fakeStream() {
  const track = {
    readyState: 'live',
    stop() {
      this.readyState = 'ended';
    },
  };
  const stream = { getTracks: () => [track] } as unknown as MediaStream;
  return { stream, track };
}

export function installCamera(getUserMedia: () => Promise<MediaStream>) {
  const spy = vi.fn(getUserMedia);
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia: spy },
  });
  return spy;
}

export function removeCamera() {
  Reflect.deleteProperty(navigator, 'mediaDevices');
}

export function rejectCamera(name: string) {
  return installCamera(() => Promise.reject(new DOMException('no', name)));
}

type Detection = { rawValue: string; format: string };

/** A detector whose answer for camera frames and for photos can be changed while a test runs. */
export function fakeDetector() {
  const state: { frame: Detection[]; photo: Detection[] } = {
    frame: [],
    photo: [],
  };
  const detect = vi.fn((source: unknown) =>
    Promise.resolve(
      source instanceof HTMLVideoElement ? state.frame : state.photo,
    ),
  );
  return { state, detect };
}

export function installPhotoDecoding() {
  const close = vi.fn();
  const createImageBitmap = vi.fn(() => Promise.resolve({ close }));
  vi.stubGlobal('createImageBitmap', createImageBitmap);
  return { createImageBitmap, close };
}

export const EAN13 = { rawValue: '4006381333931', format: 'ean_13' };
export const EAN8 = { rawValue: '96385074', format: 'ean_8' };
