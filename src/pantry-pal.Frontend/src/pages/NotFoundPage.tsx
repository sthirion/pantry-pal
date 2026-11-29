import { useTranslation } from 'react-i18next';
import { Link, useOutletContext } from 'react-router';
import type { ShellContext } from '../components/AppShell';

export function NotFoundPage() {
  const { t } = useTranslation();
  const shell = useOutletContext<ShellContext | null>();
  return (
    <main className="screen">
      {shell?.alerts}
      <h1>{t('notFound.title')}</h1>
      <Link to="/lists">{t('notFound.link')}</Link>
    </main>
  );
}
