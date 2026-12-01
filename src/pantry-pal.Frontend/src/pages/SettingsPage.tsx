import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import type { ShellContext } from '../components/AppShell';
import { NotificationSetting } from '../components/NotificationSetting';

/** Per-device settings. Other settings sections are added here as separate headed sections. */
export function SettingsPage() {
  const { t } = useTranslation();
  const shell = useOutletContext<ShellContext | null>();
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
    </main>
  );
}
