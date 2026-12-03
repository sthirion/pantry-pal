import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { OfflineNotice } from '../hooks/useOfflineNotice';
import { OFFLINE_NOTICE_ID } from './SyncStatus';

function focusIsVisible(element: HTMLElement) {
  try {
    return element.matches(':focus-visible');
  } catch {
    return true;
  }
}

/** The offline symbol in the header. Pressing it shows the offline notice under the header again. */
export function OfflineDetails({ notice }: { notice: OfflineNotice }) {
  const { t } = useTranslation();
  const tipId = useId();
  return (
    <span className="status-icon">
      <button
        type="button"
        className="icon-button"
        aria-label={t('sync.offlineLabel')}
        aria-describedby={`${OFFLINE_NOTICE_ID} ${tipId}`}
        onFocus={(event) => {
          // Keyboard focus holds the notice open; a mouse click leaves focus behind and must not.
          if (focusIsVisible(event.currentTarget)) notice.setPaused(true);
        }}
        onBlur={() => notice.setPaused(false)}
        onClick={notice.show}
      >
        <svg viewBox="0 0 24 24" width="24" height="24" aria-hidden="true">
          <path
            d="M3 9a15 15 0 0 1 16-2M6 12a10 10 0 0 1 9-2M9 15a5 5 0 0 1 4-1M12 19h.01M3 3l18 18"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
      <span id={tipId} role="tooltip" className="status-icon__tip">
        {t('sync.offlineLabel')}
      </span>
    </span>
  );
}
