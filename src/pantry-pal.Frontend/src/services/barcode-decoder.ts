// The WebAssembly decoder. Import this only dynamically: the file name is what gives the lazy build chunk its
// `/assets/barcode-decoder-<hash>.js` name.
import {
  BarcodeDetector,
  prepareZXingModule,
  purgeZXingModule,
} from 'barcode-detector/ponyfill';
import wasmUrl from 'zxing-wasm/reader/zxing_reader.wasm?url';
import { BARCODE_FORMATS } from './barcodeDetection.types';
import type { FrameDetector } from './barcodeDetection.types';

// By default the `.wasm` comes from a public CDN; this serves the copy bundled with the app. The object is a
// constant so that the library recognizes it and instantiates the module only once.
const SELF_HOSTED = {
  locateFile: (path: string, prefix: string) =>
    path.endsWith('.wasm') ? wasmUrl : prefix + path,
};

/** Resolves once the WebAssembly module is ready, so a download failure is known before any scan. */
export async function createWasmDetector(): Promise<FrameDetector> {
  try {
    await prepareZXingModule({ overrides: SELF_HOSTED, fireImmediately: true });
  } catch (error) {
    // The library keeps the failed attempt; drop it so that the next open can try again.
    purgeZXingModule();
    throw error;
  }
  return new BarcodeDetector({ formats: [...BARCODE_FORMATS] });
}
