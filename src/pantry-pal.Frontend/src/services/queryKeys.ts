export const QUERY_KEYS = {
  me: ['me'] as const,
  storedSession: ['stored-session'] as const,
  manageNamesRefresh: ['manage-names-refresh'] as const,
  appearance: (userId: string | undefined) =>
    ['appearance', userId ?? null] as const,
  storedAppearance: (userId: string | undefined) =>
    ['appearance-stored', userId ?? null] as const,
  appearanceImage: (userId: string | undefined, imageId: string | null) =>
    ['appearance-image', userId ?? null, imageId] as const,
};
