import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useDismissiblePopup } from '../hooks/useDismissiblePopup';

export function OfflineDetails() {
  const { t } = useTranslation();
  const id = useId();
  const popup = useDismissiblePopup();

  return (
    <div
      className="offline-details"
      onBlur={popup.onBlur}
      onKeyDown={popup.onKeyDown}
    >
      <button
        ref={popup.triggerRef}
        type="button"
        className="icon-button"
        aria-label={t('sync.offlineDetails')}
        aria-expanded={popup.open}
        aria-controls={popup.open ? id : undefined}
        onPointerDown={popup.onTriggerPointerDown}
        onClick={() => (popup.open ? popup.close(true) : popup.setOpen(true))}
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
      {popup.open && (
        <div
          id={id}
          ref={popup.panelRef}
          role="dialog"
          aria-label={t('sync.offlineDetails')}
          className="popup offline-details__panel"
        >
          <p>{t('sync.offline')}</p>
          <button
            ref={popup.closeRef}
            type="button"
            className="button button--secondary"
            onClick={() => popup.close(true)}
          >
            {t('sync.close')}
          </button>
        </div>
      )}
    </div>
  );
}
