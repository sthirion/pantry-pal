import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createWasmDetector } from './barcode-decoder';
import { loadBarcodeDetector, pickBarcode } from './barcodeDetection';

vi.mock('./barcode-decoder', () => ({ createWasmDetector: vi.fn() }));

const FOUR = ['ean_13', 'ean_8', 'upc_a', 'upc_e'];
const wasm = { detect: vi.fn() };

function installNative(supported: () => Promise<string[]>) {
  const built = vi.fn();
  class Native {
    static getSupportedFormats = supported;
    constructor(options: unknown) {
      built(options);
    }
    detect = vi.fn();
  }
  vi.stubGlobal('BarcodeDetector', Native);
  return { Native, built };
}

beforeEach(() => {
  vi.unstubAllGlobals();
  vi.mocked(createWasmDetector).mockReset().mockResolvedValue(wasm);
});

describe('loadBarcodeDetector', () => {
  it('uses the native detector, limited to the four formats, when it reads all of them', async () => {
    const { Native, built } = installNative(() =>
      Promise.resolve([...FOUR, 'qr_code']),
    );

    const detector = await loadBarcodeDetector();

    expect(detector).toBeInstanceOf(Native);
    expect(built).toHaveBeenCalledWith({ formats: FOUR });
    expect(createWasmDetector).not.toHaveBeenCalled();
  });

  it.each(FOUR)(
    'loads the WebAssembly decoder when the native one lacks %s',
    async (missing) => {
      installNative(() =>
        Promise.resolve(FOUR.filter((format) => format !== missing)),
      );

      await expect(loadBarcodeDetector()).resolves.toBe(wasm);
    },
  );

  it('loads the WebAssembly decoder when the native one cannot list its formats', async () => {
    installNative(() => Promise.reject(new Error('broken')));

    await expect(loadBarcodeDetector()).resolves.toBe(wasm);
  });

  it('loads the WebAssembly decoder when there is no native one', async () => {
    await expect(loadBarcodeDetector()).resolves.toBe(wasm);
  });

  it('rejects when the WebAssembly decoder cannot be loaded', async () => {
    vi.mocked(createWasmDetector).mockRejectedValue(new Error('offline'));

    await expect(loadBarcodeDetector()).rejects.toThrow('offline');
  });
});

describe('pickBarcode', () => {
  it('normalizes a 12-digit UPC-A to 13 digits and keeps the reported format', () => {
    expect(
      pickBarcode([{ rawValue: '036000291452', format: 'upc_a' }]),
    ).toEqual({ value: '0036000291452', format: 'upc_a' });
  });

  it.each([
    ['13-digit', '0042100005264'],
    ['12-digit', '042100005264'],
    ['8-digit', '04252614'],
  ])('reports a %s UPC-E value as its 8 digits', (_length, rawValue) => {
    expect(pickBarcode([{ rawValue, format: 'upc_e' }])).toEqual({
      value: '04252614',
      format: 'upc_e',
    });
  });

  it('skips a long UPC-E value that has no 8-digit form', () => {
    const found = pickBarcode([
      { rawValue: '0036000291452', format: 'upc_e' },
      { rawValue: '96385074', format: 'ean_8' },
    ]);

    expect(found?.value).toBe('96385074');
  });

  it('ignores an expanded UPC-E whose 8-digit form is to be ignored', () => {
    const found = pickBarcode(
      [{ rawValue: '0042100005264', format: 'upc_e' }],
      new Set(['04252614']),
    );

    expect(found).toBeNull();
  });

  it('skips other symbologies and rejected numbers, then takes the first valid one', () => {
    const found = pickBarcode([
      { rawValue: '4006381333931', format: 'qr_code' },
      { rawValue: '4006381333932', format: 'ean_13' },
      { rawValue: '96385074', format: 'ean_8' },
      { rawValue: '4006381333931', format: 'ean_13' },
    ]);

    expect(found).toEqual({ value: '96385074', format: 'ean_8' });
  });

  it('skips numbers that are to be ignored', () => {
    const found = pickBarcode(
      [
        { rawValue: '4006381333931', format: 'ean_13' },
        { rawValue: '96385074', format: 'ean_8' },
      ],
      new Set(['4006381333931']),
    );

    expect(found?.value).toBe('96385074');
  });

  it('finds nothing in an empty result', () => {
    expect(pickBarcode([])).toBeNull();
  });
});
