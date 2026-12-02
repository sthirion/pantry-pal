import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import {
  useSyncNotices,
  dismissDropped,
  reportSyncFailure,
} from '../services/syncNotices';
import { syncEngine } from '../services/sync-engine';
import type { SyncStatus as Status } from '../hooks/useSyncStatus';

export function SyncStatus({ status }: { status: Status }) {
  const { t } = useTranslation();
  const { online, pendingCount, reviewCount } = status;

  return (
    <div className="sync-status">
      <p role="status" className="muted sync-status__summary">
        {!online && (
          <span className="visually-hidden">{t('sync.offline')} </span>
        )}
        {pendingCount > 0 && (
          <span>{t('sync.pending', { count: pendingCount })}</span>
        )}
        {reviewCount > 0 && (
          <span> {t('sync.reviewSummary', { count: reviewCount })}</span>
        )}
      </p>
    </div>
  );
}

export function SyncAlerts() {
  const { t } = useTranslation();
  const { droppedStatus, authRequired, syncError, transferSuccess } =
    useSyncNotices();

  return (
    <>
      {authRequired && (
        <p role="alert" className="error-text">
          {t('sync.authRequired')}{' '}
          <Link to="/sign-in">{t('sync.signInLink')}</Link>
        </p>
      )}
      {syncError && (
        <p role="alert" className="error-text">
          {t('sync.failure')}{' '}
          <button
            type="button"
            className="button button--secondary"
            onClick={() => void syncEngine.sync().catch(reportSyncFailure)}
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
