import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  BarcodeDetector,
  prepareZXingModule,
  purgeZXingModule,
} from 'barcode-detector/ponyfill';
import { createWasmDetector } from './barcode-decoder';

vi.mock('barcode-detector/ponyfill', () => ({
  BarcodeDetector: vi.fn(),
  prepareZXingModule: vi.fn(),
  purgeZXingModule: vi.fn(),
}));

type Options = {
  overrides: { locateFile: (path: string, prefix: string) => string };
  fireImmediately: boolean;
};

const options = (call: number) =>
  vi.mocked(prepareZXingModule).mock.calls[call]![0] as unknown as Options;

beforeEach(() => {
  vi.mocked(prepareZXingModule)
    .mockReset()
    .mockResolvedValue(undefined as never);
  vi.mocked(purgeZXingModule).mockReset();
  vi.mocked(BarcodeDetector).mockReset();
});

describe('createWasmDetector', () => {
  it('instantiates the module at once, loading the .wasm file bundled with the app', async () => {
    await createWasmDetector();

    const { overrides, fireImmediately } = options(0);
    const url = overrides.locateFile('zxing_reader.wasm', 'https://cdn.test/');
    expect(fireImmediately).toBe(true);
    expect(url).toMatch(/zxing_reader.*\.wasm/);
    expect(url).not.toMatch(/^https?:/);
  });

  it('leaves other files where the library expects them', async () => {
    await createWasmDetector();

    expect(options(0).overrides.locateFile('other.data', '/base/')).toBe(
      '/base/other.data',
    );
  });

  it('passes the same overrides each time, so that the module is instantiated once', async () => {
    await createWasmDetector();
    await createWasmDetector();

    expect(options(1).overrides).toBe(options(0).overrides);
  });

  it('reads only the four retail formats', async () => {
    await createWasmDetector();

    expect(BarcodeDetector).toHaveBeenCalledWith({
      formats: ['ean_13', 'ean_8', 'upc_a', 'upc_e'],
    });
  });

  it('forgets a failed download and rejects, so that a later open can retry', async () => {
    vi.mocked(prepareZXingModule).mockRejectedValue(new Error('offline'));

    await expect(createWasmDetector()).rejects.toThrow('offline');

    expect(purgeZXingModule).toHaveBeenCalledTimes(1);
    expect(BarcodeDetector).not.toHaveBeenCalled();
  });
});
