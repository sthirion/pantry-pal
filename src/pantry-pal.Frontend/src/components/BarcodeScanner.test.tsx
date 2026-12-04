import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { SCAN_INTERVAL_MS } from '../hooks/useBarcodeScanner';
import { i18n } from '../i18n';
import { createWasmDetector } from '../services/barcode-decoder';
import type { ScanMode } from '../services/barcodeDetection.types';
import {
  EAN13,
  EAN8,
  fakeDetector,
  fakeStream,
  installCamera,
  installPhotoDecoding,
  rejectCamera,
  removeCamera,
} from '../test/barcodeBrowser';
import { BarcodeScanner } from './BarcodeScanner';

vi.mock('../services/barcode-decoder', () => ({ createWasmDetector: vi.fn() }));

const PHOTO = new File(['x'], 'code.png', { type: 'image/png' });

let detector: ReturnType<typeof fakeDetector>;
let photos: ReturnType<typeof installPhotoDecoding>;
let camera: ReturnType<typeof fakeStream>;

beforeEach(() => {
  vi.useFakeTimers();
  detector = fakeDetector();
  photos = installPhotoDecoding();
  camera = fakeStream();
  installCamera(() => Promise.resolve(camera.stream));
  vi.mocked(createWasmDetector).mockReset().mockResolvedValue(detector);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  removeCamera();
});

const tick = (ms = 0) => act(() => vi.advanceTimersByTimeAsync(ms));
const nextFrame = () => tick(SCAN_INTERVAL_MS);

async function open(mode: ScanMode = 'single') {
  const onResult = vi.fn();
  const onClose = vi.fn();
  const view = render(
    <BarcodeScanner mode={mode} onResult={onResult} onClose={onClose} />,
  );
  await tick();
  return { onResult, onClose, ...view };
}

const photoInput = () =>
  screen.getByLabelText<HTMLInputElement>(
    'Take or choose a photo of a barcode',
  );
const manualInput = () => screen.getByLabelText('Barcode number');
const video = () => screen.queryByTestId('scanner-video');
const resultRegion = () => screen.getByTestId('scanner-result');
const alertTexts = () =>
  screen.queryAllByRole('alert').map((alert) => alert.textContent);

async function choosePhoto(file: File = PHOTO) {
  fireEvent.change(photoInput(), { target: { files: [file] } });
  await tick();
}

async function typeNumber(text: string) {
  fireEvent.change(manualInput(), { target: { value: text } });
  fireEvent.click(screen.getByRole('button', { name: 'Use number' }));
  await tick();
}

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function pendingDecoder() {
  const load = deferred<ReturnType<typeof fakeDetector>>();
  vi.mocked(createWasmDetector).mockReturnValue(load.promise);
  return load;
}

describe('camera scanning', () => {
  it('asks for the rear camera without audio and shows it without an error', async () => {
    const getUserMedia = installCamera(() => Promise.resolve(camera.stream));

    await open();

    expect(getUserMedia).toHaveBeenCalledWith({
      video: { facingMode: { ideal: 'environment' } },
      audio: false,
    });
    expect((video() as HTMLVideoElement).srcObject).toBe(camera.stream);
    expect(video()).toHaveAttribute('aria-hidden', 'true');
    expect(alertTexts()).toEqual([]);
    expect(screen.queryByText('Starting the camera…')).not.toBeInTheDocument();
  });

  it('says that the camera is starting while permission is pending', async () => {
    installCamera(() => new Promise(() => {}));

    await open();

    expect(screen.getByText('Starting the camera…')).toHaveAttribute(
      'role',
      'status',
    );
    expect(video()).toBeInTheDocument();
    expect(photoInput()).toBeEnabled();
  });

  it('reports one result in single mode, then stops the camera and detecting', async () => {
    detector.state.frame = [EAN13];
    const { onResult } = await open();
    const decoded = detector.detect.mock.calls.length;

    await nextFrame();
    await nextFrame();

    expect(onResult.mock.calls).toEqual([
      [{ value: '4006381333931', format: 'ean_13', source: 'camera' }],
    ]);
    expect(camera.track.readyState).toBe('ended');
    expect(detector.detect).toHaveBeenCalledTimes(decoded);
  });

  it('does not announce a result itself in single mode', async () => {
    detector.state.frame = [EAN13];

    await open();

    expect(screen.queryByTestId('scanner-result')).not.toBeInTheDocument();
    expect(screen.queryByText(/Scanned/)).not.toBeInTheDocument();
  });

  it('ignores other symbologies and rejected numbers and keeps scanning', async () => {
    detector.state.frame = [
      { rawValue: '4006381333931', format: 'qr_code' },
      { rawValue: '4006381333932', format: 'ean_13' },
    ];
    const { onResult } = await open();
    await nextFrame();

    expect(onResult).not.toHaveBeenCalled();
    expect(camera.track.readyState).toBe('live');
    detector.state.frame = [EAN8];
    await nextFrame();
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it('keeps scanning after a frame that cannot be read', async () => {
    detector.detect.mockRejectedValueOnce(new Error('video not ready'));
    detector.state.frame = [EAN13];
    const { onResult } = await open();

    await nextFrame();

    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it('reports each distinct code once in continuous mode and keeps the camera running', async () => {
    detector.state.frame = [EAN13];
    const { onResult } = await open('continuous');
    await nextFrame();
    await nextFrame();
    detector.state.frame = [EAN13, EAN8];
    await nextFrame();
    await nextFrame();

    expect(onResult.mock.calls.map(([result]) => result.value)).toEqual([
      '4006381333931',
      '96385074',
    ]);
    expect(camera.track.readyState).toBe('live');
  });

  it('reports a code again after the scanner was reopened', async () => {
    detector.state.frame = [EAN13];
    const first = await open('continuous');
    first.unmount();
    camera = fakeStream();

    const second = await open('continuous');

    expect(second.onResult).toHaveBeenCalledTimes(1);
  });

  it('reports a typed number and a photo again after the camera reported them', async () => {
    detector.state.frame = [EAN13];
    detector.state.photo = [EAN13];
    const { onResult } = await open('continuous');

    await typeNumber('4006381333931');
    await choosePhoto();

    expect(onResult.mock.calls.map(([result]) => result.source)).toEqual([
      'camera',
      'manual',
      'photo',
    ]);
  });

  it('does not report from the camera a number that was typed before', async () => {
    const { onResult } = await open('continuous');
    await typeNumber('4006381333931');
    detector.state.frame = [EAN13];

    await nextFrame();

    expect(onResult).toHaveBeenCalledTimes(1);
  });
});

describe('announcements in continuous mode', () => {
  it('announces each result in a live region that stays mounted', async () => {
    await open('continuous');
    const region = resultRegion();
    expect(region).toHaveAttribute('role', 'status');
    expect(region).toBeEmptyDOMElement();

    detector.state.frame = [EAN13];
    await nextFrame();

    expect(resultRegion()).toBe(region);
    expect(region).toHaveTextContent('Scanned 4006381333931');
  });

  it('changes nothing for an ignored duplicate', async () => {
    detector.state.frame = [EAN13];
    await open('continuous');
    const text = resultRegion().firstChild;

    await nextFrame();

    expect(resultRegion().firstChild).toBe(text);
  });

  it('announces the same number again when it is entered again', async () => {
    await open('continuous');
    await typeNumber('4006381333931');
    const text = resultRegion().firstChild;

    await typeNumber('4006381333931');

    expect(resultRegion().firstChild).not.toBe(text);
    expect(resultRegion()).toHaveTextContent('Scanned 4006381333931');
  });
});

describe('closing', () => {
  it('asks the caller to close from the Close button', async () => {
    const { onClose } = await open();

    fireEvent.click(screen.getByRole('button', { name: 'Close' }));

    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('asks the caller to close on Escape, without letting the dialog close itself', async () => {
    const { onClose } = await open();
    const event = new Event('cancel', { cancelable: true });

    fireEvent(screen.getByRole('dialog'), event);

    expect(onClose).toHaveBeenCalledTimes(1);
    expect(event.defaultPrevented).toBe(true);
  });

  it('stays open when the file chooser is cancelled', async () => {
    const { onClose, onResult } = await open();

    fireEvent(photoInput(), new Event('cancel', { bubbles: true }));
    fireEvent.change(photoInput(), { target: { files: [] } });
    await tick();

    expect(onClose).not.toHaveBeenCalled();
    expect(onResult).not.toHaveBeenCalled();
    expect(alertTexts()).toEqual([]);
  });

  it('stops every camera track when it is unmounted', async () => {
    const { unmount } = await open();

    unmount();

    expect(camera.track.readyState).toBe('ended');
  });

  it('stops a stream that is granted after it was unmounted, and reports nothing', async () => {
    const grant = deferred<MediaStream>();
    installCamera(() => grant.promise);
    detector.state.frame = [EAN13];
    const { unmount, onResult } = await open();

    unmount();
    grant.resolve(camera.stream);
    await nextFrame();

    expect(camera.track.readyState).toBe('ended');
    expect(onResult).not.toHaveBeenCalled();
  });

  it('opens as a modal where the browser supports it', async () => {
    const showModal = vi.fn();
    HTMLDialogElement.prototype.showModal = showModal;
    try {
      await open();

      expect(showModal).toHaveBeenCalled();
    } finally {
      Reflect.deleteProperty(HTMLDialogElement.prototype, 'showModal');
    }
  });
});

describe('focus', () => {
  function opener() {
    const button = document.createElement('button');
    document.body.append(button);
    button.focus();
    return button;
  }

  it('moves to Close on open and back to the opener on unmount', async () => {
    const button = opener();
    const { unmount } = await open();
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();

    unmount();

    expect(button).toHaveFocus();
    button.remove();
  });

  it.each([
    ['removed', (button: HTMLButtonElement) => button.remove()],
    ['disabled', (button: HTMLButtonElement) => (button.disabled = true)],
  ])('leaves an opener that was %s alone', async (_, spoil) => {
    const button = opener();
    const { unmount } = await open();
    spoil(button);
    const focus = vi.spyOn(button, 'focus');

    unmount();

    expect(focus).not.toHaveBeenCalled();
    button.remove();
  });
});

describe('camera and decoder problems', () => {
  it.each([
    ['NotAllowedError', /Camera access was denied/],
    ['NotFoundError', /No camera was found/],
    ['OverconstrainedError', /No camera was found/],
    ['NotReadableError', /camera could not be started/],
  ])('explains %s and keeps the fallbacks usable', async (name, message) => {
    rejectCamera(name);

    await open();

    expect(screen.getByRole('alert')).toHaveTextContent(message);
    expect(video()).not.toBeInTheDocument();
    expect(photoInput()).toBeEnabled();
    expect(manualInput()).toBeEnabled();
  });

  it('explains a browser without camera access', async () => {
    removeCamera();

    await open();

    expect(screen.getByRole('alert')).toHaveTextContent(
      /This browser cannot open the camera here/,
    );
    expect(photoInput()).toBeEnabled();
    expect(manualInput()).toBeEnabled();
  });

  it('stops the camera, disables photos and keeps manual entry when the decoder cannot load', async () => {
    const load = pendingDecoder();
    const { onResult } = await open();

    load.reject(new Error('offline'));
    await tick();

    expect(alertTexts()).toEqual([
      expect.stringMatching(/The scanner is not available/),
    ]);
    expect(camera.track.readyState).toBe('ended');
    expect(video()).not.toBeInTheDocument();
    expect(photoInput()).toBeDisabled();
    await typeNumber('4006381333931');
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it('stops a stream granted after the decoder failed, and shows only the decoder message', async () => {
    const grant = deferred<MediaStream>();
    installCamera(() => grant.promise);
    vi.mocked(createWasmDetector).mockRejectedValue(new Error('offline'));
    await open();

    grant.resolve(camera.stream);
    await tick();

    expect(camera.track.readyState).toBe('ended');
    expect(alertTexts()).toEqual([
      expect.stringMatching(/The scanner is not available/),
    ]);
    expect(screen.queryByText('Starting the camera…')).not.toBeInTheDocument();
  });
});

describe('photo', () => {
  beforeEach(() => {
    rejectCamera('NotFoundError');
  });

  it('reports a barcode found in a photo and releases the bitmap', async () => {
    detector.state.photo = [EAN13];
    const { onResult } = await open();

    await choosePhoto();

    expect(photos.createImageBitmap).toHaveBeenCalledWith(PHOTO);
    expect(onResult.mock.calls).toEqual([
      [{ value: '4006381333931', format: 'ean_13', source: 'photo' }],
    ]);
    expect(photos.close).toHaveBeenCalled();
  });

  it('accepts images and clears the field so that the same file can be chosen again', async () => {
    await open();
    const cleared = vi.fn();
    Object.defineProperty(photoInput(), 'value', {
      configurable: true,
      get: () => '',
      set: cleared,
    });

    await choosePhoto();

    expect(photoInput()).toHaveAttribute('accept', 'image/*');
    expect(photoInput()).not.toHaveAttribute('capture');
    expect(cleared).toHaveBeenCalledWith('');
  });

  it.each([
    [
      'has no supported barcode',
      () => (detector.state.photo = [{ rawValue: 'hi', format: 'qr_code' }]),
    ],
    [
      'is not an image',
      () => photos.createImageBitmap.mockRejectedValue(new Error('bad')),
    ],
  ])('says that a photo which %s cannot be read', async (_, arrange) => {
    arrange();
    const { onResult } = await open();

    await choosePhoto();

    expect(screen.getByTestId('scanner-photo-error')).toHaveTextContent(
      /No barcode could be read/,
    );
    expect(onResult).not.toHaveBeenCalled();
    expect(photoInput()).toBeEnabled();
  });

  it('removes the unreadable message once the next photo can be read', async () => {
    const { onResult } = await open();
    await choosePhoto();
    detector.state.photo = [EAN13];

    await choosePhoto();

    expect(screen.queryByTestId('scanner-photo-error')).not.toBeInTheDocument();
    expect(onResult).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a typed number', () => typeNumber('4006381333931')],
    [
      'a camera result',
      async () => {
        detector.state.frame = [EAN13];
        await nextFrame();
      },
    ],
  ])(
    'removes the unreadable message after %s in continuous mode',
    async (_, report) => {
      installCamera(() => Promise.resolve(camera.stream));
      const { onResult } = await open('continuous');
      await choosePhoto();
      expect(screen.getByTestId('scanner-photo-error')).toBeInTheDocument();

      await report();

      expect(onResult).toHaveBeenCalledTimes(1);
      expect(
        screen.queryByTestId('scanner-photo-error'),
      ).not.toBeInTheDocument();
    },
  );

  it('says that a photo is being prepared rather than that the camera is starting', async () => {
    installCamera(() => new Promise(() => {}));
    pendingDecoder();
    await open();

    await choosePhoto();

    expect(
      screen.getByText('Preparing the scanner to read your photo…'),
    ).toBeInTheDocument();
    expect(screen.queryByText('Starting the camera…')).not.toBeInTheDocument();
  });

  it('holds a photo while the decoder loads and decodes only the latest one', async () => {
    const load = pendingDecoder();
    detector.state.photo = [EAN13];
    const { onResult } = await open();
    const latest = new File(['y'], 'second.png', { type: 'image/png' });
    await choosePhoto();
    await choosePhoto(latest);
    expect(
      screen.getByText('Preparing the scanner to read your photo…'),
    ).toHaveAttribute('role', 'status');

    load.resolve(detector);
    await tick();

    expect(photos.createImageBitmap.mock.calls).toEqual([[latest]]);
    expect(onResult).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/Preparing the scanner/)).not.toBeInTheDocument();
  });

  it('shows only the decoder message when loading fails with a photo held', async () => {
    const load = pendingDecoder();
    const { onResult } = await open();
    await choosePhoto();

    load.reject(new Error('offline'));
    await tick();

    expect(screen.queryByTestId('scanner-photo-error')).not.toBeInTheDocument();
    expect(screen.queryByText(/Preparing the scanner/)).not.toBeInTheDocument();
    expect(screen.getByTestId('scanner-error')).toHaveTextContent(
      /The scanner is not available/,
    );
    expect(photoInput()).toBeDisabled();
    expect(onResult).not.toHaveBeenCalled();
  });

  it('reports nothing when it is unmounted while a photo waits for the decoder', async () => {
    const load = pendingDecoder();
    detector.state.photo = [EAN13];
    const { onResult, unmount } = await open();
    await choosePhoto();

    unmount();
    load.resolve(detector);
    await tick();

    expect(onResult).not.toHaveBeenCalled();
  });

  it('drops a photo still being read when single mode has already reported', async () => {
    const reading = deferred<{ close: () => void }>();
    photos.createImageBitmap.mockReturnValue(reading.promise);
    detector.state.photo = [EAN8];
    const { onResult } = await open();
    await choosePhoto();
    await typeNumber('4006381333931');

    reading.resolve({ close: vi.fn() });
    await tick();

    expect(onResult).toHaveBeenCalledTimes(1);
  });
});

describe('manual entry', () => {
  beforeEach(() => {
    rejectCamera('NotFoundError');
  });

  it('reports a trimmed number with no format when Enter is pressed', async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    const onResult = vi.fn();
    render(
      <BarcodeScanner mode="single" onResult={onResult} onClose={vi.fn()} />,
    );

    await user.type(manualInput(), ' 036000291452 {Enter}');

    expect(onResult.mock.calls).toEqual([
      [{ value: '0036000291452', format: null, source: 'manual' }],
    ]);
  });

  it('asks for digits on a numeric keyboard without autofill', async () => {
    await open();

    expect(manualInput()).toHaveAttribute('inputmode', 'numeric');
    expect(manualInput()).toHaveAttribute('autocomplete', 'off');
    expect(manualInput()).toHaveAttribute('aria-invalid', 'false');
  });

  it.each([
    ['12345', 'That is not a valid barcode number.'],
    ['4006381333932', 'That is not a valid barcode number.'],
    ['4006-381333931', 'That is not a valid barcode number.'],
    ['abcdefgh', 'That is not a valid barcode number.'],
    ['', 'Enter a barcode number.'],
    ['   ', 'Enter a barcode number.'],
  ])('rejects "%s" with an inline error', async (text, message) => {
    const { onResult } = await open();

    await typeNumber(text);

    expect(manualInput()).toHaveAttribute('aria-invalid', 'true');
    expect(manualInput()).toHaveAccessibleDescription(
      expect.stringContaining(message),
    );
    expect(onResult).not.toHaveBeenCalled();
  });

  it('keeps the error while the field is edited and clears it on a valid submit', async () => {
    await open('continuous');
    await typeNumber('12345');

    fireEvent.change(manualInput(), { target: { value: '4006381333931' } });
    expect(manualInput()).toHaveAttribute('aria-invalid', 'true');
    await typeNumber('4006381333931');

    expect(manualInput()).toHaveAttribute('aria-invalid', 'false');
    expect(manualInput()).toHaveValue('');
  });
});

describe('translations', () => {
  const english = structuredClone(i18n.getResourceBundle('en', 'translation'));
  const mark = (strings: object): object =>
    Object.fromEntries(
      Object.entries(strings).map(([key, value]) => [
        key,
        typeof value === 'string' ? `~${value}` : mark(value as object),
      ]),
    );

  beforeEach(() => {
    i18n.addResourceBundle(
      'en',
      'translation',
      { scanner: mark(english.scanner as object) },
      true,
      true,
    );
  });
  afterEach(() => {
    i18n.addResourceBundle('en', 'translation', english, true, true);
  });

  const text = () => screen.getByTestId('scanner-dialog').textContent;

  it('takes the title, buttons, labels and camera status from the translations', async () => {
    installCamera(() => new Promise(() => {}));

    await open();

    for (const shown of [
      '~Scan a barcode',
      '~Close',
      '~Starting the camera…',
      '~Take or choose a photo of a barcode',
      '~Barcode number',
      '~Use number',
    ]) {
      expect(text()).toContain(shown);
    }
  });

  it('takes the error messages and the announcement from the translations', async () => {
    rejectCamera('NotAllowedError');
    await open('continuous');
    const input = screen.getByTestId('scanner-manual-input');
    const submit = screen.getByTestId('scanner-manual-submit');

    fireEvent.click(submit);
    expect(text()).toContain('~Enter a barcode number.');
    fireEvent.change(input, { target: { value: '1' } });
    fireEvent.click(submit);
    expect(text()).toContain('~That is not a valid barcode number.');
    fireEvent.change(screen.getByTestId('scanner-photo'), {
      target: { files: [PHOTO] },
    });
    await tick();
    expect(text()).toContain('~No barcode could be read');
    expect(text()).toContain('~Camera access was denied.');
    fireEvent.change(input, { target: { value: EAN8.rawValue } });
    fireEvent.click(submit);
    await tick();
    expect(text()).toContain('~Scanned 96385074');
  });

  it.each([
    ['NotFoundError', '~No camera was found.'],
    ['NotReadableError', '~The camera could not be started.'],
  ])('takes the %s message from the translations', async (name, message) => {
    rejectCamera(name);

    await open();

    expect(text()).toContain(message);
  });

  it('takes the unsupported and unavailable messages and the photo status from the translations', async () => {
    removeCamera();
    const load = pendingDecoder();
    await open();
    expect(text()).toContain('~This browser cannot open the camera here.');

    fireEvent.change(screen.getByTestId('scanner-photo'), {
      target: { files: [PHOTO] },
    });
    await tick();
    expect(text()).toContain('~Preparing the scanner to read your photo…');
    load.reject(new Error('offline'));
    await tick();

    expect(text()).toContain('~The scanner is not available.');
  });
});

describe('accessibility', () => {
  async function violations() {
    vi.useRealTimers();
    // The dialog is rendered on its own here, so page-level landmark rules do not apply.
    const results = await axe.run(document.body, {
      rules: { region: { enabled: false } },
    });
    return results.violations;
  }

  it('is named by its title and has no violations with the camera running', async () => {
    await open();

    expect(
      screen.getByRole('dialog', { name: 'Scan a barcode' }),
    ).toBeInTheDocument();
    expect(await violations()).toEqual([]);
  });

  it('has no violations with a camera error and a manual error as separate alerts', async () => {
    rejectCamera('NotAllowedError');
    await open();
    await typeNumber('1');

    expect(screen.getAllByRole('alert')).toHaveLength(2);
    expect(await violations()).toEqual([]);
  });

  it('has no violations after a continuous-mode result', async () => {
    detector.state.frame = [EAN13];
    await open('continuous');

    expect(await violations()).toEqual([]);
  });

  it('puts the controls in the keyboard order Close, photo, number, Use number', async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    render(
      <BarcodeScanner mode="single" onResult={vi.fn()} onClose={vi.fn()} />,
    );
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();

    await user.tab();
    expect(photoInput()).toHaveFocus();
    await user.tab();
    expect(manualInput()).toHaveFocus();
    await user.tab();
    expect(screen.getByRole('button', { name: 'Use number' })).toHaveFocus();
  });
});
