import { useEffect, useState } from 'react';
import type { ImageBytes } from '../services/appearance.types';

/** A blob URL for downloaded image bytes; it is revoked when the bytes change or the component goes away. */
export function useObjectUrl(
  image: ImageBytes | undefined,
): string | undefined {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    if (!image) {
      setUrl(undefined);
      return;
    }
    const created = URL.createObjectURL(
      new Blob([image.data], { type: image.contentType }),
    );
    setUrl(created);
    return () => {
      URL.revokeObjectURL(created);
      setUrl(undefined);
    };
  }, [image]);
  return url;
}

export type ImageLoad = 'idle' | 'loading' | 'loaded' | 'failed';

/** Loads an image off-screen to learn whether it can be shown. `attempt` forces another try. */
export function useImageLoad(url: string | undefined, attempt = 0): ImageLoad {
  const [result, setResult] = useState<{
    url: string;
    attempt: number;
    outcome: 'loaded' | 'failed';
  }>();
  useEffect(() => {
    if (!url) return;
    let active = true;
    const probe = new Image();
    probe.onload = () =>
      active && setResult({ url, attempt, outcome: 'loaded' });
    probe.onerror = () =>
      active && setResult({ url, attempt, outcome: 'failed' });
    probe.src = url;
    return () => {
      active = false;
      probe.onload = null;
      probe.onerror = null;
    };
  }, [url, attempt]);
  if (!url) return 'idle';
  return result?.url === url && result.attempt === attempt
    ? result.outcome
    : 'loading';
}
