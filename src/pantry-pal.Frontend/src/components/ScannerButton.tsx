import { useEffect, useId, useRef, useState } from 'react';
import type { FocusEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useMatch } from 'react-router';
import { useDevicePreferences } from '../hooks/useDevicePreferences';
import { ScanSession } from './ScanSession';

/** How long the "scanner is off" message stays once nothing hovers or focuses it. */
export const HINT_DURATION_MS = 5000;

/**
 * The header scanner icon. On, it opens the scanner over the list that is open (if any). Off, it stays focusable
 * (`aria-disabled`) and activating it explains where to turn the scanner on, without asking for the camera.
 */
export function ScannerButton() {
  const { t } = useTranslation();
  const { scannerEnabled } = useDevicePreferences();
  const listId = useMatch('/lists/:listId')?.params.listId ?? null;
  const buttonRef = useRef<HTMLButtonElement>(null);
  const hintId = useId();
  const [scanning, setScanning] = useState(false);
  const [hintOpen, setHintOpen] = useState(false);
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const showHint = hintOpen && !scannerEnabled;
  const paused = hovered || focused;

  useEffect(() => {
    if (scannerEnabled) setHintOpen(false);
    else setScanning(false);
  }, [scannerEnabled]);

  useEffect(() => {
    if (!showHint || paused) return;
    // Leaving the message starts a full period again: the effect runs anew when hover and focus end.
    const timer = setTimeout(() => setHintOpen(false), HINT_DURATION_MS);
    return () => clearTimeout(timer);
  }, [showHint, paused]);

  useEffect(() => {
    if (!showHint) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') return;
      setHintOpen(false);
      buttonRef.current?.focus();
    };
    document.addEventListener('keydown', onKeyDown);
    return () => document.removeEventListener('keydown', onKeyDown);
  }, [showHint]);

  useEffect(() => {
    if (!showHint) {
      setHovered(false);
      setFocused(false);
    }
  }, [showHint]);

  const onHintBlur = (event: FocusEvent<HTMLElement>) => {
    if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
  };

  return (
    <div className="app-header__scanner">
      <button
        ref={buttonRef}
        type="button"
        className={
          scannerEnabled
            ? 'app-header__scanner-button'
            : 'app-header__scanner-button app-header__scanner-button--off'
        }
        aria-label={t('scanner.open')}
        aria-disabled={!scannerEnabled}
        aria-describedby={showHint ? hintId : undefined}
        data-testid="header-scanner"
        onClick={() => (scannerEnabled ? setScanning(true) : setHintOpen(true))}
      >
        <svg viewBox="0 0 24 24" width="22" height="22" aria-hidden="true">
          <path
            d="M3 6V4a1 1 0 0 1 1-1h2M18 3h2a1 1 0 0 1 1 1v2M21 18v2a1 1 0 0 1-1 1h-2M6 21H4a1 1 0 0 1-1-1v-2M7 8v8M10 8v8M14 8v8M17 8v8"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
      <div role="status">
        {showHint && (
          <div
            id={hintId}
            className="app-header__scanner-hint"
            data-testid="scanner-hint"
            onMouseEnter={() => setHovered(true)}
            onMouseLeave={() => setHovered(false)}
            onFocus={() => setFocused(true)}
            onBlur={onHintBlur}
          >
            <span>{t('scanner.disabled.message')}</span>{' '}
            <Link to="/settings/scanner" onClick={() => setHintOpen(false)}>
              {t('scanner.disabled.link')}
            </Link>
          </div>
        )}
      </div>
      {scanning && scannerEnabled && (
        <ScanSession listId={listId} onClose={() => setScanning(false)} />
      )}
    </div>
  );
}
