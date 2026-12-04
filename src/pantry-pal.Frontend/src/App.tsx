import { useTranslation } from 'react-i18next';
import { Navigate, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ProtectedRoute } from './components/ProtectedRoute';
import { ItemsPage } from './pages/ItemsPage';
import { ListsLayout } from './pages/ListsLayout';
import { ListsPage } from './pages/ListsPage';
import { ManageItemsPage } from './pages/ManageItemsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import {
  NotificationsPage,
  PlaceholderPage,
  ScannerSettingsPage,
  ThemesPage,
} from './pages/SettingsPages';
import { SignInPage } from './pages/SignInPage';

export function App() {
  const { t } = useTranslation();
  const placeholder = (path: string, key: string) => (
    <Route path={path} element={<PlaceholderPage title={t(key)} />} />
  );
  return (
    <ErrorBoundary>
      <Routes>
        <Route path="/sign-in" element={<SignInPage />} />
        <Route element={<ProtectedRoute />}>
          <Route element={<AppShell />}>
            <Route path="/" element={<Navigate to="/lists" replace />} />
            <Route element={<ListsLayout />}>
              <Route path="/lists" element={<ListsPage />} />
              <Route path="/lists/:listId" element={<ItemsPage />} />
            </Route>
            <Route
              path="/settings"
              element={<Navigate to="/settings/themes" replace />}
            />
            <Route path="/settings/themes" element={<ThemesPage />} />
            <Route
              path="/settings/notifications"
              element={<NotificationsPage />}
            />
            {placeholder('/settings/font-size', 'nav.fontSize')}
            <Route path="/settings/scanner" element={<ScannerSettingsPage />} />
            {placeholder('/account/profile', 'nav.profile')}
            {placeholder('/account/credentials', 'nav.credentials')}
            {placeholder('/manage/lists', 'nav.lists')}
            <Route path="/manage-items" element={<ManageItemsPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </ErrorBoundary>
  );
}
