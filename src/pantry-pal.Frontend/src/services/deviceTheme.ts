import type { ThemePreference } from './appearance.types';
import {
  getDevicePreferences,
  subscribeDevicePreferences,
} from './devicePreferences';

/** Browser chrome colours for an explicit choice; they match `--color-bg` of each theme in theme.css. */
export const THEME_COLORS = { dark: '#121212', light: '#ffffff' } as const;

const THEME_ATTRIBUTE = 'data-theme';
const OVERRIDE_META = 'data-device-theme';

/**
 * Applies the device's choice to the document. System removes every override, so the device's own
 * light/dark setting (a CSS media query, and the media-qualified theme-color tags) keeps deciding.
 */
export function applyTheme(
  preference: ThemePreference,
  root: HTMLElement = document.documentElement,
): void {
  const doc = root.ownerDocument;
  doc.head.querySelector(`meta[${OVERRIDE_META}]`)?.remove();
  if (preference === 'system') {
    root.removeAttribute(THEME_ATTRIBUTE);
    return;
  }
  root.setAttribute(THEME_ATTRIBUTE, preference);
  // First in the head and without a media query, so it wins over the two media-qualified tags.
  const meta = doc.createElement('meta');
  meta.name = 'theme-color';
  meta.content = THEME_COLORS[preference];
  meta.setAttribute(OVERRIDE_META, '');
  doc.head.prepend(meta);
}

/** Applies the saved theme now and after every change; call once at start-up, before the first render. */
export function initDeviceTheme(): () => void {
  applyTheme(getDevicePreferences().theme);
  let applied = getDevicePreferences().theme;
  return subscribeDevicePreferences(() => {
    const { theme } = getDevicePreferences();
    if (theme === applied) return;
    applied = theme;
    applyTheme(theme);
  });
}
