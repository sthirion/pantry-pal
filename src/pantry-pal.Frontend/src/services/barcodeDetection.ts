import { compressToUpcE, normalizeBarcode } from '@pantry-pal/shared';
import { BARCODE_FORMATS } from './barcodeDetection.types';
import type { FrameDetector, ScanFormat } from './barcodeDetection.types';

const UPC_E_LENGTH = 8;

interface NativeDetectorClass {
  new (options: { formats: ScanFormat[] }): FrameDetector;
  getSupportedFormats(): Promise<readonly string[]>;
}

async function createNativeDetector(): Promise<FrameDetector | null> {
  const Native = (globalThis as { BarcodeDetector?: NativeDetectorClass })
    .BarcodeDetector;
  if (!Native) return null;
  try {
    const supported = await Native.getSupportedFormats();
    if (!BARCODE_FORMATS.every((format) => supported.includes(format))) {
      return null;
    }
    return new Native({ formats: [...BARCODE_FORMATS] });
  } catch {
    // A native detector that cannot say what it supports is treated as missing.
    return null;
  }
}

/**
 * The native detector when it reads all four formats, otherwise the self-hosted WebAssembly one. The latter is a
 * separate chunk that is only requested here. Rejects when it cannot be loaded.
 */
export async function loadBarcodeDetector(): Promise<FrameDetector> {
  const native = await createNativeDetector();
  if (native) return native;
  const { createWasmDetector } = await import('./barcode-decoder');
  return createWasmDetector();
}

/**
 * The number as `normalizeBarcode` gives it for the same code typed in. Decoders may return a UPC-E code expanded to
 * its 12 or 13 digit UPC-A form, so that is compressed back to the 8 digits printed under the bars.
 */
function decodedValue(rawValue: string, format: ScanFormat): string | null {
  const expanded = format === 'upc_e' && rawValue.length > UPC_E_LENGTH;
  return normalizeBarcode(expanded ? compressToUpcE(rawValue) : rawValue);
}

/**
 * The first detection, in decoder order, that is a supported format with a valid number which is not in `ignored`.
 */
export function pickBarcode(
  detections: Awaited<ReturnType<FrameDetector['detect']>>,
  ignored?: ReadonlySet<string>,
): { value: string; format: ScanFormat } | null {
  for (const detection of detections) {
    const format = BARCODE_FORMATS.find((known) => known === detection.format);
    const value = format ? decodedValue(detection.rawValue, format) : null;
    if (format && value && !ignored?.has(value)) return { value, format };
  }
  return null;
}
