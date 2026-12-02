import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { chooseSeasonalBackground } from '../services/appearanceSeasons';
import { loadImage } from '../services/appearanceCache';
import { BACKGROUND_ASSET_URLS } from '../services/backgroundAssets';
import { QUERY_KEYS } from '../services/queryKeys';
import { accessOf, type AppearanceState } from './useAppearance';
import { useDevicePreferences } from './useDevicePreferences';
import { useImageLoad, useObjectUrl } from './useImageLoad';
import { useSeasonClock } from './useSeasonClock';
import { useWideLayout } from './useWideLayout';

export type BackgroundDisplay =
  /** Plain mode, a season without an image, or nothing known yet. */
  | { readonly kind: 'none' }
  /** The wide layout hides decorative images on this device; the household's choice is untouched. */
  | { readonly kind: 'suppressed' }
  | { readonly kind: 'loading' }
  | { readonly kind: 'ready'; readonly url: string }
  /** The image cannot be shown right now: not cached and not reachable, missing, or broken. */
  | { readonly kind: 'unavailable' }
  | { readonly kind: 'forbidden' };

export interface Background {
  readonly display: BackgroundDisplay;
  /** Looks again for the household's state and image. */
  readonly retry: () => void;
}

/** What this device shows behind the app for the household's background choice. */
export function useBackground(
  userId: string | undefined,
  appearanceState: AppearanceState,
): Background {
  const queryClient = useQueryClient();
  const wide = useWideLayout();
  const preferences = useDevicePreferences();
  const now = useSeasonClock();
  const [attempt, setAttempt] = useState(0);
  const { appearance, access, refresh } = appearanceState;
  const mode = appearance?.background.mode;
  const imageId = appearance?.background.imageId ?? null;

  const asset =
    mode === 'seasonal'
      ? chooseSeasonalBackground(now, preferences).asset
      : null;
  const image = useQuery({
    queryKey: QUERY_KEYS.appearanceImage(userId, imageId),
    queryFn: () => loadImage(userId!, imageId!),
    enabled: !wide && mode === 'uploaded' && imageId !== null && !!userId,
    retry: false,
    networkMode: 'always',
    staleTime: Infinity,
  });
  const imageAccess = accessOf(image.error);
  useEffect(() => {
    if (imageAccess === 'unauthorized') {
      void queryClient.invalidateQueries({ queryKey: QUERY_KEYS.me });
    }
  }, [imageAccess, queryClient]);

  const objectUrl = useObjectUrl(
    wide || mode !== 'uploaded' ? undefined : image.data,
  );
  const url = asset !== null ? BACKGROUND_ASSET_URLS[asset] : objectUrl;
  const load = useImageLoad(wide ? undefined : url, attempt);

  const retry = () => {
    setAttempt((count) => count + 1);
    void image.refetch();
    refresh().catch(() => undefined);
  };

  return { display: displayOf(), retry };

  function displayOf(): BackgroundDisplay {
    if (!appearance || access !== 'ok' || mode === 'plain') {
      return { kind: 'none' };
    }
    if (wide) return { kind: 'suppressed' };
    if (mode === 'seasonal' && asset === null) return { kind: 'none' };
    if (mode === 'uploaded') {
      if (imageId === null || imageAccess === 'unauthorized') {
        return { kind: 'none' };
      }
      if (imageAccess === 'forbidden') return { kind: 'forbidden' };
      if (image.isError) return { kind: 'unavailable' };
    }
    if (!url || load === 'loading' || load === 'idle') {
      return { kind: 'loading' };
    }
    return load === 'loaded' ? { kind: 'ready', url } : { kind: 'unavailable' };
  }
}
