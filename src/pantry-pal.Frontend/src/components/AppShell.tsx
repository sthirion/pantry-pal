import { useId } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, NavLink, Outlet } from 'react-router';
import { APP_VERSION } from '../appVersion';
import { useSignOut } from '../hooks/useSignOut';
import { useAppBadge } from '../hooks/useAppBadge';
import { useAppearance } from '../hooks/useAppearance';
import { useBackground } from '../hooks/useBackground';
import { useDismissiblePopup } from '../hooks/useDismissiblePopup';
import { usePushRemovalFlush } from '../hooks/usePushRemovalFlush';
import { useSession } from '../hooks/useSession';
import { useSyncEngine } from '../hooks/useSyncEngine';
import { useOfflineNotice } from '../hooks/useOfflineNotice';
import { useSyncStatus } from '../hooks/useSyncStatus';
import { SyncAlerts, SyncStatus } from './SyncStatus';
import { AppBackground } from './AppBackground';
import { AppLogo } from './AppLogo';
import { Avatar } from './Avatar';
import { FlyoutGroup, FlyoutMenu } from './FlyoutMenu';
import { OfflineDetails } from './OfflineDetails';
import { PairingRejections } from './PairingRejections';
import { PreservedNames } from './PreservedNames';
import { ScannerButton } from './ScannerButton';

const NAV_GROUPS = [
  {
    label: 'nav.account',
    links: [
      { to: '/account/profile', label: 'nav.profile' },
      { to: '/account/credentials', label: 'nav.credentials' },
    ],
  },
  {
    label: 'nav.manage',
    links: [
      { to: '/manage/lists', label: 'nav.lists' },
      { to: '/manage-items', label: 'nav.items' },
    ],
  },
  {
    label: 'nav.settings',
    links: [
      { to: '/settings/font-size', label: 'nav.fontSize' },
      { to: '/settings/themes', label: 'nav.themes' },
      { to: '/settings/notifications', label: 'nav.notifications' },
      { to: '/settings/scanner', label: 'nav.scanner' },
    ],
  },
] as const;

export interface ShellContext {
  alerts: ReactNode;
}

export function AppShell() {
  const { t } = useTranslation();
  const signOut = useSignOut();
  const status = useSyncStatus();
  const session = useSession();
  const menu = useDismissiblePopup();
  const offlineNotice = useOfflineNotice(status.online);
  const onlineTipId = useId();
  useSyncEngine();
  useAppBadge();
  usePushRemovalFlush();
  const userId = session.status === 'signedIn' ? session.me.user.id : undefined;
  const appearance = useAppearance(userId);
  const { display } = useBackground(userId, appearance);
  const user = session.status === 'signedIn' ? session.me : null;
  const alerts = (
    <>
      {signOut.isError && (
        <p role="alert" className="error-text">
          {t('signOut.error')}
        </p>
      )}
      <SyncAlerts />
      <PairingRejections />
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
          <Link to="/lists" className="app-header__home">
            <AppLogo />
          </Link>
          {status.online ? (
            <span className="status-icon app-header__online">
              <span
                className="app-header__online-icon"
                role="img"
                aria-label={t('sync.online')}
                aria-describedby={onlineTipId}
                tabIndex={0}
              >
                <svg
                  viewBox="0 0 24 24"
                  width="20"
                  height="20"
                  aria-hidden="true"
                >
                  <path
                    d="M2 9a15 15 0 0 1 20 0M5.5 12.5a10 10 0 0 1 13 0M9 16a5 5 0 0 1 6 0M12 19.5h.01"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth="2"
                    strokeLinecap="round"
                  />
                </svg>
              </span>
              <span
                id={onlineTipId}
                role="tooltip"
                className="status-icon__tip"
              >
                {t('sync.online')}
              </span>
            </span>
          ) : (
            <OfflineDetails notice={offlineNotice} />
          )}
        </div>
        {user && (
          <div className="app-header__actions">
            <ScannerButton />
            <FlyoutMenu
              menu={menu}
              className="app-header__account"
              panelClassName="app-header__menu"
              triggerClassName="app-header__avatar-button"
              label={t('account.menuLabel', { name: user.user.name })}
              title={user.user.name}
              trigger={<Avatar name={user.user.name} />}
            >
              <div className="flyout__header">
                <span className="flyout__header-name">{user.user.name}</span>
                <span className="flyout__header-detail muted">
                  {user.household.name}
                </span>
              </div>{' '}
              {NAV_GROUPS.map((group) => (
                <FlyoutGroup key={group.label} label={t(group.label)}>
                  {group.links.map((link) => (
                    <NavLink
                      key={link.to}
                      to={link.to}
                      role="menuitem"
                      className="flyout__item"
                      onClick={() => menu.close(true)}
                    >
                      {t(link.label)}
                    </NavLink>
                  ))}
                </FlyoutGroup>
              ))}
              <div role="separator" className="flyout__separator" />
              <button
                type="button"
                role="menuitem"
                className="flyout__item"
                disabled={signOut.isPending}
                onClick={() => signOut.mutate()}
              >
                {signOut.isPending ? t('signOut.pending') : t('signOut.button')}
              </button>
              <div className="flyout__footer muted">
                {t('nav.version', { version: APP_VERSION })}
              </div>
            </FlyoutMenu>
          </div>
        )}{' '}
      </header>
      <SyncStatus status={status} offlineNotice={offlineNotice} />
      <div className="app-scroll">
        <Outlet context={{ alerts } satisfies ShellContext} />
      </div>
    </div>
  );
}
