import { useId } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { NavLink, Outlet } from 'react-router';
import { useSignOut } from '../hooks/useSignOut';
import { useAppBadge } from '../hooks/useAppBadge';
import { useAppearance } from '../hooks/useAppearance';
import { useBackground } from '../hooks/useBackground';
import { useDismissiblePopup } from '../hooks/useDismissiblePopup';
import { usePushRemovalFlush } from '../hooks/usePushRemovalFlush';
import { useSession } from '../hooks/useSession';
import { useSyncEngine } from '../hooks/useSyncEngine';
import { useSyncStatus } from '../hooks/useSyncStatus';
import { SyncAlerts, SyncStatus } from './SyncStatus';
import { AppBackground } from './AppBackground';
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
  const session = useSession();
  const menu = useDismissiblePopup();
  const menuId = useId();
  useSyncEngine();
  useAppBadge();
  usePushRemovalFlush();
  const userId = session.status === 'signedIn' ? session.me.user.id : undefined;
  const appearance = useAppearance(userId);
  const { display } = useBackground(userId, appearance);
  const identity =
    session.status === 'signedIn'
      ? t('account.identity', {
          name: session.me.user.name,
          household: session.me.household.name,
        })
      : null;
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
    <div
      className={
        display.kind === 'ready'
          ? 'app-shell app-shell--decorated'
          : 'app-shell'
      }
    >
      {display.kind === 'ready' && <AppBackground url={display.url} />}
      <header className="app-header">
        <div className="app-header__identity">
          <AppLogo />
          {!status.online && <OfflineDetails />}
        </div>
        {identity && (
          <div className="app-header__actions">
            <NavLink
              to="/settings"
              className="button button--secondary app-header__settings"
            >
              {t('settings.link')}
            </NavLink>
            <div
              className="app-header__account"
              onBlur={menu.onBlur}
              onKeyDown={menu.onKeyDown}
            >
              <button
                ref={menu.triggerRef}
                type="button"
                className="button button--secondary app-header__account-button"
                title={identity}
                aria-haspopup="menu"
                aria-expanded={menu.open}
                aria-controls={menu.open ? menuId : undefined}
                onPointerDown={menu.onTriggerPointerDown}
                onClick={() =>
                  menu.open ? menu.close(true) : menu.setOpen(true)
                }
              >
                {identity}
              </button>
              {menu.open && (
                <div
                  id={menuId}
                  ref={menu.panelRef}
                  role="menu"
                  className="popup app-header__menu"
                  onPointerDown={(event) => {
                    if (event.button === 0) event.preventDefault();
                  }}
                >
                  <button
                    ref={menu.closeRef}
                    type="button"
                    role="menuitem"
                    className="button button--secondary"
                    disabled={signOut.isPending}
                    onClick={() => signOut.mutate()}
                  >
                    {signOut.isPending
                      ? t('signOut.pending')
                      : t('signOut.button')}
                  </button>
                </div>
              )}
            </div>
          </div>
        )}
      </header>
      <SyncStatus status={status} />
      <div className="app-scroll">
        <Outlet context={{ alerts } satisfies ShellContext} />
      </div>
    </div>
  );
}
