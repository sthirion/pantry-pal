import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet } from 'react-router';
import { useSignOut } from '../hooks/useSignOut';
import { useSyncEngine } from '../hooks/useSyncEngine';
import { useSyncStatus } from '../hooks/useSyncStatus';
import { SyncAlerts, SyncStatus } from './SyncStatus';
import { AppLogo } from './AppLogo';
import { OfflineDetails } from './OfflineDetails';
import { PreservedNames } from './PreservedNames';

export interface ShellContext {
  alerts: ReactNode;
}

export function AppShell() {
  const { t } = useTranslation();
  const signOut = useSignOut();
  const status = useSyncStatus();
  useSyncEngine();
  const alerts = (
    <>
      {signOut.isError && (
        <p role="alert" className="error-text">
          {t('signOut.error')}
        </p>
      )}
      <SyncAlerts />
      <PreservedNames />
    </>
  );
  return (
    <div className="app-shell">
      <header className="app-header">
        <div className="app-header__identity">
          <AppLogo />
          {!status.online && <OfflineDetails />}
        </div>
        <button
          type="button"
          className="button button--secondary"
          disabled={signOut.isPending}
          onClick={() => signOut.mutate()}
        >
          {signOut.isPending ? t('signOut.pending') : t('signOut.button')}
        </button>
      </header>
      <SyncStatus status={status} />
      <div className="app-scroll">
        <Outlet context={{ alerts } satisfies ShellContext} />
      </div>
    </div>
  );
}
