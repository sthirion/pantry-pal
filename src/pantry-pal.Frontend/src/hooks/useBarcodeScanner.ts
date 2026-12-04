import { useCallback, useEffect, useRef, useState } from 'react';
import { loadBarcodeDetector, pickBarcode } from '../services/barcodeDetection';
import type {
  FrameDetector,
  ScanMode,
  ScanResult,
} from '../services/barcodeDetection.types';

/** Pause between two camera frames, counted from the end of the previous decode. */
export const SCAN_INTERVAL_MS = 150;

const CAMERA_REQUEST: MediaStreamConstraints = {
  video: { facingMode: { ideal: 'environment' } },
  audio: false,
};

export type CameraProblem =
  | 'denied'
  | 'noCamera'
  | 'unsupported'
  | 'cameraFailed';

type CameraState = 'starting' | 'running' | 'stopped' | CameraProblem;

type DecoderState =
  | { readonly status: 'loading' }
  | { readonly status: 'ready'; readonly detector: FrameDetector }
  | { readonly status: 'unavailable' };

type PhotoState = 'idle' | 'pending' | 'unreadable';

/** Everything that belongs to one open scanner and is released when it unmounts. */
interface Session {
  closed: boolean;
  /** Set once the camera must not run or report any more; a stream granted later is stopped at once. */
  cameraDone: boolean;
  stream: MediaStream | null;
  /** Only the photo holding the latest number may report. */
  photoRequest: number;
  readonly reported: Set<string>;
  readonly detector: Promise<FrameDetector>;
}

function stopTracks(stream: MediaStream) {
  for (const track of stream.getTracks()) track.stop();
}

function stopCamera(session: Session) {
  session.cameraDone = true;
  if (session.stream) stopTracks(session.stream);
  session.stream = null;
}

function cameraProblem(error: unknown): CameraProblem {
  const name = (error as { name?: unknown } | null)?.name;
  if (name === 'NotAllowedError') return 'denied';
  if (name === 'NotFoundError' || name === 'OverconstrainedError') {
    return 'noCamera';
  }
  return 'cameraFailed';
}

/** `null` when the file is not an image the browser can open, or holds no supported barcode. */
async function readPhoto(detector: FrameDetector, file: Blob) {
  let bitmap: ImageBitmap | undefined;
  try {
    bitmap = await createImageBitmap(file);
    return pickBarcode(await detector.detect(bitmap));
  } catch {
    return null;
  } finally {
    bitmap?.close();
  }
}

/** The camera, the lazily loaded decoder and the reporting rules of one open barcode scanner. */
export function useBarcodeScanner(
  mode: ScanMode,
  onResult: (result: ScanResult) => void,
) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const sessionRef = useRef<Session | null>(null);
  const onResultRef = useRef(onResult);
  const [camera, setCamera] = useState<CameraState>(() =>
    typeof navigator.mediaDevices?.getUserMedia === 'function'
      ? 'starting'
      : 'unsupported',
  );
  const [decoder, setDecoder] = useState<DecoderState>({ status: 'loading' });
  const [photo, setPhoto] = useState<PhotoState>('idle');
  // The id changes with every report, so that the same text is announced again.
  const [announcement, setAnnouncement] = useState<{
    readonly id: number;
    readonly value: string;
  } | null>(null);

  useEffect(() => {
    onResultRef.current = onResult;
  }, [onResult]);

  useEffect(() => {
    const session: Session = {
      closed: false,
      cameraDone: false,
      stream: null,
      photoRequest: 0,
      reported: new Set(),
      detector: loadBarcodeDetector(),
    };
    sessionRef.current = session;
    session.detector.then(
      (detector) => {
        if (!session.closed) setDecoder({ status: 'ready', detector });
      },
      () => {
        if (session.closed) return;
        stopCamera(session);
        setCamera('stopped');
        setDecoder({ status: 'unavailable' });
        setPhoto('idle');
      },
    );
    if (typeof navigator.mediaDevices?.getUserMedia === 'function') {
      navigator.mediaDevices.getUserMedia(CAMERA_REQUEST).then(
        (stream) => {
          if (session.cameraDone) {
            stopTracks(stream);
            return;
          }
          session.stream = stream;
          if (videoRef.current) videoRef.current.srcObject = stream;
          setCamera('running');
        },
        (error: unknown) => {
          if (!session.cameraDone) setCamera(cameraProblem(error));
        },
      );
    }
    return () => {
      session.closed = true;
      stopCamera(session);
    };
  }, []);

  const report = useCallback(
    (result: ScanResult) => {
      const session = sessionRef.current;
      if (!session || session.closed) return;
      session.reported.add(result.value);
      if (mode === 'single') {
        stopCamera(session);
        session.photoRequest += 1;
        setCamera('stopped');
        setPhoto('idle');
      } else {
        setAnnouncement((previous) => ({
          id: (previous?.id ?? 0) + 1,
          value: result.value,
        }));
        setPhoto((state) => (state === 'unreadable' ? 'idle' : state));
      }
      onResultRef.current(result);
    },
    [mode],
  );

  const detector = decoder.status === 'ready' ? decoder.detector : null;
  useEffect(() => {
    const session = sessionRef.current;
    const video = videoRef.current;
    if (camera !== 'running' || !detector || !session || !video) return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const scan = async () => {
      let found: ReturnType<typeof pickBarcode> = null;
      try {
        // A code stays in view for many frames: the camera reports each number only once.
        found = pickBarcode(await detector.detect(video), session.reported);
      } catch {
        // A frame that cannot be read, for example while the video is still starting, is skipped.
      }
      if (cancelled || session.cameraDone) return;
      if (found) report({ ...found, source: 'camera' });
      if (!session.cameraDone) timer = setTimeout(scan, SCAN_INTERVAL_MS);
    };
    void scan();
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [camera, detector, report]);

  const decodePhoto = async (file: Blob) => {
    const session = sessionRef.current;
    if (!session) return;
    const request = ++session.photoRequest;
    const superseded = () => session.closed || request !== session.photoRequest;
    setPhoto('pending');
    let ready: FrameDetector;
    try {
      ready = await session.detector;
    } catch {
      return; // The decoder alert already explains this.
    }
    if (superseded()) return;
    const found = await readPhoto(ready, file);
    if (superseded()) return;
    if (!found) {
      setPhoto('unreadable');
      return;
    }
    setPhoto('idle');
    report({ ...found, source: 'photo' });
  };

  const decoderUnavailable = decoder.status === 'unavailable';
  const cameraVisible = camera === 'starting' || camera === 'running';
  return {
    videoRef,
    cameraVisible: cameraVisible && !decoderUnavailable,
    cameraStarting: camera === 'starting' && !decoderUnavailable,
    problem: decoderUnavailable
      ? ('decoderUnavailable' as const)
      : cameraVisible || camera === 'stopped'
        ? null
        : camera,
    decoderUnavailable,
    photoPreparing: photo === 'pending' && decoder.status === 'loading',
    photoUnreadable: photo === 'unreadable',
    announcement,
    decodePhoto,
    reportManual: (value: string) =>
      report({ value, format: null, source: 'manual' }),
  };
}
