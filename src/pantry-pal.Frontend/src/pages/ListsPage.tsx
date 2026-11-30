import { useOutletContext } from 'react-router';
import { useLists } from '../hooks/useLists';
import { ListsBrowser } from '../components/ListsBrowser';
import type { ShellContext } from '../components/AppShell';

/** Home screen: the household's lists with counts and list creation. */
export function ListsPage() {
  const shell = useOutletContext<ShellContext | null>();
  const state = useLists();

  return (
    <main className="app-main">
      {shell?.alerts}
      <ListsBrowser state={state} />
    </main>
  );
}
