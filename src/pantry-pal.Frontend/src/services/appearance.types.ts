/** The household's shared background choice. */
export type BackgroundMode = 'plain' | 'seasonal' | 'uploaded';

export const BACKGROUND_MODES: readonly BackgroundMode[] = [
  'plain',
  'seasonal',
  'uploaded',
];

/** `GET`/`PUT /api/appearance` and the `PUT /api/appearance/image` response. */
export interface HouseholdAppearance {
  readonly background: {
    readonly mode: BackgroundMode;
    readonly imageId: string | null;
  };
  /** Household appearance revision; it only grows. */
  readonly revision: number;
}

/** The colour theme chosen on this device. */
export type ThemePreference = 'system' | 'light' | 'dark';

export const THEME_PREFERENCES: readonly ThemePreference[] = [
  'system',
  'light',
  'dark',
];

export type Hemisphere = 'northern' | 'southern';

export type ClimateSeason = 'spring' | 'summer' | 'autumn' | 'winter';

export const CLIMATE_SEASONS: readonly ClimateSeason[] = [
  'spring',
  'summer',
  'autumn',
  'winter',
];

export type ShoppingSeason =
  | 'valentines'
  | 'easter'
  | 'memorialDay'
  | 'independenceDay'
  | 'friendsDay'
  | 'laborDay'
  | 'halloween'
  | 'thanksgiving'
  | 'christmas'
  | 'newYear';

export const SHOPPING_SEASONS: readonly ShoppingSeason[] = [
  'valentines',
  'easter',
  'memorialDay',
  'independenceDay',
  'friendsDay',
  'laborDay',
  'halloween',
  'thanksgiving',
  'christmas',
  'newYear',
];

/** One decorative background image shipped with the app. */
export type BackgroundAsset = ClimateSeason | ShoppingSeason;

/** The bytes of an authorized uploaded image, as kept in memory and on this device. */
export interface ImageBytes {
  readonly data: ArrayBuffer;
  readonly contentType: string;
}

/** Where the hemisphere used for climate seasons came from. */
export type HemisphereSource = 'default' | 'manual' | 'location';

export interface DevicePreferences {
  readonly theme: ThemePreference;
  readonly hemisphere: Hemisphere;
  readonly hemisphereSource: HemisphereSource;
  /** Used only while the clock is outside the seasonal table's range. */
  readonly manualSeason: ClimateSeason | null;
  /** Whether the header barcode scanner is on for this device; off until the member turns it on. */
  readonly scannerEnabled: boolean;
}
