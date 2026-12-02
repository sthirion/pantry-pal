import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import type { ShellContext } from '../components/AppShell';
import { BackgroundSetting } from '../components/BackgroundSetting';
import { NotificationSetting } from '../components/NotificationSetting';
import { SeasonSetting } from '../components/SeasonSetting';
import { ThemeSetting } from '../components/ThemeSetting';
import { useSession } from '../hooks/useSession';

/** Per-device settings. Other settings sections are added here as separate headed sections. */
export function SettingsPage() {
  const { t } = useTranslation();
  const shell = useOutletContext<ShellContext | null>();
  const session = useSession();
  const userId = session.status === 'signedIn' ? session.me.user.id : undefined;
  return (
    <main className="app-main settings">
      {shell?.alerts}
      <h1>{t('settings.title')}</h1>
      <section aria-labelledby="settings-notifications-heading">
        <h2 id="settings-notifications-heading">
          {t('settings.notifications.heading')}
        </h2>
        <NotificationSetting />
      </section>
      <section aria-labelledby="settings-appearance-heading">
        <h2 id="settings-appearance-heading">
          {t('settings.appearance.heading')}
        </h2>
        <ThemeSetting />
        <BackgroundSetting userId={userId} />
        <SeasonSetting />
      </section>
    </main>
  );
}
