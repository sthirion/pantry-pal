export const BARCODE_FORMATS = ['ean_13', 'ean_8', 'upc_a', 'upc_e'] as const;

export type ScanFormat = (typeof BARCODE_FORMATS)[number];

export type ScanSource = 'camera' | 'photo' | 'manual';

export type ScanMode = 'single' | 'continuous';

export interface ScanResult {
  /** The `normalizeBarcode` form of the number. Callers key on this. */
  readonly value: string;
  /** What the decoder said, for information only; `null` for a typed number. */
  readonly format: ScanFormat | null;
  readonly source: ScanSource;
}

/** The part of the `BarcodeDetector` API that the native class and the ponyfill share. */
export interface FrameDetector {
  detect(
    source: HTMLVideoElement | ImageBitmap,
  ): Promise<readonly { readonly rawValue: string; readonly format: string }[]>;
}
