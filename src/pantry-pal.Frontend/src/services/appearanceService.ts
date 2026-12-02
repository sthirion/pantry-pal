import { apiBytesRequest, apiRequest } from './apiClient';
import {
  BACKGROUND_MODES,
  type BackgroundMode,
  type HouseholdAppearance,
  type ImageBytes,
} from './appearance.types';

const BASE_URL = '/api/appearance';

/** The server's upload limit; a larger file is refused here without being sent. */
export const MAX_UPLOAD_BYTES = 10_485_760;

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** A 2xx answer that is not an appearance: its effect on the server cannot be known. */
export class InvalidAppearanceResponseError extends Error {
  constructor() {
    super('The appearance response was malformed.');
    this.name = 'InvalidAppearanceResponseError';
  }
}

/** Accepts only the documented response shape. */
export function parseAppearance(value: unknown): HouseholdAppearance {
  const body = value as {
    background?: { mode?: unknown; imageId?: unknown };
    revision?: unknown;
  } | null;
  const mode = BACKGROUND_MODES.find((m) => m === body?.background?.mode);
  const imageId = body?.background?.imageId;
  const revision = body?.revision;
  if (
    !mode ||
    !(
      imageId === null ||
      (typeof imageId === 'string' && UUID_PATTERN.test(imageId))
    ) ||
    typeof revision !== 'number' ||
    !Number.isInteger(revision) ||
    revision < 0
  ) {
    throw new InvalidAppearanceResponseError();
  }
  return { background: { mode, imageId }, revision };
}

export const appearanceService = {
  get: async () => parseAppearance(await apiRequest<unknown>(BASE_URL)),
  setMode: async (mode: BackgroundMode) =>
    parseAppearance(
      await apiRequest<unknown>(BASE_URL, { method: 'PUT', body: { mode } }),
    ),
  uploadImage: async (file: Blob) => {
    const form = new FormData();
    form.append('file', file);
    return parseAppearance(
      await apiRequest<unknown>(`${BASE_URL}/image`, {
        method: 'PUT',
        body: form,
      }),
    );
  },
  getImage: async (imageId: string): Promise<ImageBytes> => {
    const image = await apiBytesRequest(
      `${BASE_URL}/images/${encodeURIComponent(imageId)}`,
    );
    const contentType = image.contentType.split(';')[0]!.trim().toLowerCase();
    if (!IMAGE_TYPES.includes(contentType)) {
      throw new InvalidAppearanceResponseError();
    }
    return { data: image.data, contentType };
  },
};
