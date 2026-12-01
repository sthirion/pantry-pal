import { Navigate, Route, Routes } from 'react-router';
import { AppShell } from './components/AppShell';
import { ErrorBoundary } from './components/ErrorBoundary';
import { ProtectedRoute } from './components/ProtectedRoute';
import { ItemsPage } from './pages/ItemsPage';
import { ListsLayout } from './pages/ListsLayout';
import { ListsPage } from './pages/ListsPage';
import { ManageItemsPage } from './pages/ManageItemsPage';
import { NotFoundPage } from './pages/NotFoundPage';
import { SettingsPage } from './pages/SettingsPage';
import { SignInPage } from './pages/SignInPage';

export function App() {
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
            <Route path="/settings" element={<SettingsPage />} />
            <Route path="/manage-items" element={<ManageItemsPage />} />
            <Route path="*" element={<NotFoundPage />} />
          </Route>
        </Route>
      </Routes>
    </ErrorBoundary>
  );
}
