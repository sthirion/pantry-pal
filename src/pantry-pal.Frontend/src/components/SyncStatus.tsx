import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  useSyncNotices,
  dismissDropped,
  hasSourceFailure,
  reportSyncFailure,
} from '../services/syncNotices';
import { refreshSuggestions } from '../services/suggestions';
import { syncEngine } from '../services/sync-engine';
import type { OfflineNotice } from '../hooks/useOfflineNotice';
import type { SyncStatus as Status } from '../hooks/useSyncStatus';

/** The id of the offline message, so the offline button can be described by it. */
export const OFFLINE_NOTICE_ID = 'offline-notice';

export function SyncStatus({
  status,
  offlineNotice,
}: {
  status: Status;
  offlineNotice: OfflineNotice;
}) {
  const { t } = useTranslation();
  const { online, pendingCount, reviewCount } = status;
  const showOffline = !online && offlineNotice.shown;

  // The live region stays mounted so announcements work; the bar only takes room while it has something to show.
  const hasCounts = pendingCount > 0 || reviewCount > 0;
  const visible = hasCounts || showOffline;

  return (
    <div
      className={visible ? 'sync-status sync-status--visible' : 'sync-status'}
    >
      <div
        className="sync-status__inner"
        onPointerEnter={() => offlineNotice.setPaused(true)}
        onPointerLeave={() => offlineNotice.setPaused(false)}
        onFocus={() => offlineNotice.setPaused(true)}
        onBlur={() => offlineNotice.setPaused(false)}
      >
        <p role="status" className="muted sync-status__summary">
          {showOffline && (
            <span key={offlineNotice.round} className="visually-hidden">
              {t('sync.offline')}{' '}
            </span>
          )}
          {pendingCount > 0 && (
            <span>{t('sync.pending', { count: pendingCount })}</span>
          )}
          {reviewCount > 0 && (
            <span> {t('sync.reviewSummary', { count: reviewCount })}</span>
          )}
        </p>
        {!online && (
          <p
            id={OFFLINE_NOTICE_ID}
            className={
              !showOffline && hasCounts
                ? 'sync-status__offline sync-status__offline--away'
                : 'sync-status__offline'
            }
            aria-hidden="true"
          >
            <svg
              className="sync-status__offline-icon"
              viewBox="0 0 24 24"
              width="20"
              height="20"
              aria-hidden="true"
            >
              <path
                d="M3 9a15 15 0 0 1 16-2M6 12a10 10 0 0 1 9-2M9 15a5 5 0 0 1 4-1M12 19h.01M3 3l18 18"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
              />
            </svg>
            {t('sync.offline')}
          </p>
        )}
      </div>
    </div>
  );
}

function retrySync(): void {
  if (hasSourceFailure('names')) {
    // A failed refresh leaves the alert up.
    void refreshSuggestions().catch(() => undefined);
  }
  void syncEngine.retry().catch(reportSyncFailure);
}

export function SyncAlerts() {
  const { t } = useTranslation();
  const {
    droppedStatus,
    authRequired,
    syncError,
    unreadable,
    transferSuccess,
  } = useSyncNotices();

  return (
    <>
      {authRequired && (
        <p role="alert" className="error-text">
          {t('sync.authRequired')}{' '}
          <Link to="/sign-in">{t('sync.signInLink')}</Link>
        </p>
      )}
      {(syncError || unreadable) && (
        <p role="alert" className="error-text">
          {t(unreadable ? 'sync.unreadable' : 'sync.failure')}{' '}
          <button
            type="button"
            className="button button--secondary"
            onClick={retrySync}
          >
            {t('sync.retry')}
          </button>
        </p>
      )}
      {droppedStatus !== null && (
        <p role="alert" className="error-text">
          {t('sync.dropped', { status: droppedStatus })}{' '}
          <button
            type="button"
            className="button button--secondary"
            onClick={dismissDropped}
          >
            {t('sync.dismiss')}
          </button>
        </p>
      )}
      {transferSuccess && (
        <p role="status" className="visually-hidden">
          {t(`items.transfer.success.${transferSuccess.action}`, {
            name: transferSuccess.name,
          })}
        </p>
      )}
    </>
  );
}
