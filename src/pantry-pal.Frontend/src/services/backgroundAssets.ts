import type { BackgroundAsset } from './appearance.types';

/** The decorative background images shipped in `public/backgrounds`; the service worker precaches each one. */
export const BACKGROUND_ASSET_URLS: Readonly<Record<BackgroundAsset, string>> =
  {
    spring: '/backgrounds/spring.svg',
    summer: '/backgrounds/summer.svg',
    autumn: '/backgrounds/autumn.svg',
    winter: '/backgrounds/winter.jpg',
    valentines: '/backgrounds/valentines.svg',
    easter: '/backgrounds/easter.svg',
    memorialDay: '/backgrounds/memorial-day.svg',
    independenceDay: '/backgrounds/independence-day.svg',
    friendsDay: '/backgrounds/friends-day.svg',
    laborDay: '/backgrounds/labor-day.svg',
    halloween: '/backgrounds/halloween.svg',
    thanksgiving: '/backgrounds/thanksgiving.svg',
    christmas: '/backgrounds/christmas.jpg',
    newYear: '/backgrounds/new-year.svg',
  };
