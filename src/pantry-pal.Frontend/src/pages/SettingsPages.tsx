import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import type { ShellContext } from '../components/AppShell';
import { BackgroundSetting } from '../components/BackgroundSetting';
import { NotificationSetting } from '../components/NotificationSetting';
import { PageTitleBar } from '../components/PageTitleBar';
import { SeasonSetting } from '../components/SeasonSetting';
import { ThemeSetting } from '../components/ThemeSetting';
import { useSession } from '../hooks/useSession';

/** Colour theme, background image and season for this device. */
export function ThemesPage() {
  const { t } = useTranslation();
  const shell = useOutletContext<ShellContext | null>();
  const session = useSession();
  const userId = session.status === 'signedIn' ? session.me.user.id : undefined;
  return (
    <main className="app-main settings">
      <PageTitleBar title={t('nav.themes')} />
      {shell?.alerts}
      <ThemeSetting />
      <BackgroundSetting userId={userId} />
      <SeasonSetting />
    </main>
  );
}

/** Whether this device is notified about list changes. */
export function NotificationsPage() {
  const { t } = useTranslation();
  const shell = useOutletContext<ShellContext | null>();
  return (
    <main className="app-main settings">
      <PageTitleBar title={t('nav.notifications')} />
      {shell?.alerts}
      <NotificationSetting />
    </main>
  );
}

/** A screen that is linked from the menu but not built yet. */
export function PlaceholderPage({ title }: { readonly title: string }) {
  const { t } = useTranslation();
  const shell = useOutletContext<ShellContext | null>();
  return (
    <main className="app-main settings">
      <PageTitleBar title={title} />
      {shell?.alerts}
      <p>{t('nav.comingSoon')}</p>
    </main>
  );
}
