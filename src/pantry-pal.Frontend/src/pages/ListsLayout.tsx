import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Outlet, useMatch, useOutletContext } from 'react-router';
import type { ShellContext } from '../components/AppShell';
import { ListsBrowser } from '../components/ListsBrowser';
import { useLists } from '../hooks/useLists';
import type { ListsState } from '../hooks/useLists';
import { useWideLayout } from '../hooks/useWideLayout';
import { OpenList } from './ItemsPage';

/** Route layout for /lists and /lists/:listId: one screen at a time when narrow, two panes when wide. */
export function ListsLayout() {
  const wide = useWideLayout();
  const shell = useOutletContext<ShellContext | null>();
  return wide ? <SplitLists shell={shell} /> : <Outlet context={shell} />;
}

/** A polite announcement for each list selected after the layout first rendered. */
function useSelectionAnnouncement(
  listId: string | undefined,
  { summaries }: ListsState,
) {
  const { t } = useTranslation();
  const [announcement, setAnnouncement] = useState('');
  const announcedId = useRef(listId);
  const name = summaries.find(({ list }) => list.id === listId)?.list.name;

  useEffect(() => {
    if (listId === announcedId.current) return;
    if (!listId) {
      announcedId.current = undefined;
      setAnnouncement('');
    } else if (name !== undefined) {
      announcedId.current = listId;
      setAnnouncement(t('lists.pane.selected', { name }));
    }
  }, [listId, name, t]);

  return announcement;
}

function SplitLists({ shell }: { readonly shell: ShellContext | null }) {
  const { t } = useTranslation();
  const listId = useMatch('/lists/:listId')?.params.listId;
  const state = useLists();
  const headingId = useId();
  const openHeadingId = useId();
  const headingRef = useRef<HTMLHeadingElement>(null);
  const announcement = useSelectionAnnouncement(listId, state);

  return (
    <main className="app-main app-main--split">
      <section
        className="split-pane split-pane--lists"
        aria-labelledby={headingId}
      >
        {shell?.alerts}
        <ListsBrowser
          state={state}
          selectedId={listId}
          headingRef={headingRef}
          headingId={headingId}
        />
      </section>
      <section
        className="split-pane split-pane--items"
        aria-labelledby={openHeadingId}
      >
        <h2 id={openHeadingId} className="visually-hidden">
          {t('lists.pane.open')}
        </h2>
        {listId ? (
          <OpenList
            key={listId}
            listId={listId}
            embedded
            onDeleted={() => headingRef.current?.focus()}
          />
        ) : (
          <div className="split-placeholder">
            <h1>{t('lists.pane.selectTitle')}</h1>
            <p>{t('lists.pane.selectPrompt')}</p>
          </div>
        )}
      </section>
      <div
        role="status"
        aria-live="polite"
        className="visually-hidden list-selection-announcer"
        aria-atomic="true"
      >
        {announcement}
      </div>
    </main>
  );
}
