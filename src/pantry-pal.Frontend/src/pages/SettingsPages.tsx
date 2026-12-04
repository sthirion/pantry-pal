import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import type { ShellContext } from '../components/AppShell';
import { BackgroundSetting } from '../components/BackgroundSetting';
import { BarcodeScanner } from '../components/BarcodeScanner';
import { NotificationSetting } from '../components/NotificationSetting';
import { PageTitleBar } from '../components/PageTitleBar';
import { ScannerSetting } from '../components/ScannerSetting';
import { SeasonSetting } from '../components/SeasonSetting';
import { ThemeSetting } from '../components/ThemeSetting';
import { useSession } from '../hooks/useSession';
import type { ScanResult } from '../services/barcodeDetection.types';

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

/** A place to try the barcode scanner on this device. */
export function ScannerSettingsPage() {
  const { t } = useTranslation();
  const shell = useOutletContext<ShellContext | null>();
  const [open, setOpen] = useState(false);
  const [last, setLast] = useState<ScanResult | null>(null);
  return (
    <main className="app-main settings">
      <PageTitleBar title={t('nav.scanner')} />
      {shell?.alerts}
      <ScannerSetting />
      <p>{t('settings.scanner.description')}</p>
      <button
        type="button"
        className="button"
        data-testid="scanner-test"
        onClick={() => setOpen(true)}
      >
        {t('settings.scanner.test')}
      </button>
      {/* Stays mounted while the scanner is open, so that its new text is announced. */}
      <p role="status" data-testid="scanner-last">
        {last &&
          t('settings.scanner.lastScanned', {
            value: last.value,
            source: t(`settings.scanner.source.${last.source}`),
          })}
      </p>
      {open && (
        <BarcodeScanner
          mode="single"
          onResult={(result) => {
            setLast(result);
            setOpen(false);
          }}
          onClose={() => setOpen(false)}
        />
      )}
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
