import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useOutletContext } from 'react-router';
import { nameKey } from '@pantry-pal/shared';
import type { ShellContext } from '../components/AppShell';
import { ItemNameRows } from '../components/ItemNameRows';
import { NameDeleteDialog } from '../components/NameDeleteDialog';
import { PageTitleBar } from '../components/PageTitleBar';
import { useManageNames } from '../hooks/useManageNames';
import { useNameDeletion } from '../hooks/useNameDeletion';
import { useNameRename } from '../hooks/useNameRename';
import { useOnline } from '../hooks/useOnline';
import { filterNames } from '../services/manageNames';
import { SUGGESTIONS_SERVER_LIMIT } from '../services/suggestions';

interface PendingFocus {
  /** The deleted or renamed name that has to leave the list first. */
  readonly gone: string;
  /** Identity of the row to focus; `null` focuses the search field. */
  readonly target: string | null;
  /** The row's button that takes focus. */
  readonly control: 'delete' | 'rename';
}

/** Every item name the household and this device know, with search, rename and one-at-a-time delete. */
export function ManageItemsPage() {
  const { t } = useTranslation();
  const shell = useOutletContext<ShellContext | null>();
  const online = useOnline();
  const { view, names, localOnlyCount, mayBeCapped, refreshing, retry } =
    useManageNames();
  const [term, setTerm] = useState('');
  const [focusAfter, setFocusAfter] = useState<PendingFocus | null>(null);
  const searchId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const rowsRef = useRef<HTMLDivElement>(null);
  const triggerKey = useRef<string | null>(null);
  const dialogWasOpen = useRef(false);
  const matches = useMemo(() => filterNames(names, term), [names, term]);
  const matchesRef = useRef(matches);
  matchesRef.current = matches;

  const focusRow = useCallback(
    (
      identity: string | null,
      control: PendingFocus['control'] = 'delete',
    ): boolean => {
      const attribute = control === 'delete' ? 'nameKey' : 'renameKey';
      const buttons =
        rowsRef.current?.querySelectorAll<HTMLButtonElement>('button') ?? [];
      for (const button of buttons) {
        if (identity !== null && button.dataset[attribute] === identity) {
          button.focus();
          return true;
        }
      }
      return false;
    },
    [],
  );

  const onDeleted = useCallback((name: string) => {
    const rows = matchesRef.current;
    const index = rows.findIndex((row) => row.name === name);
    const neighbour = rows[index + 1] ?? rows[index - 1];
    setFocusAfter({
      gone: name,
      target: neighbour?.identity ?? null,
      control: 'delete',
    });
  }, []);

  const onRenamed = useCallback((name: string, newName: string) => {
    setFocusAfter({ gone: name, target: nameKey(newName), control: 'rename' });
  }, []);
  const renaming = useNameRename(onRenamed);

  const deletion = useNameDeletion(onDeleted);
  const { request } = deletion;

  useEffect(() => {
    if (deletion.dialog === null && dialogWasOpen.current) {
      focusRow(triggerKey.current);
    }
    dialogWasOpen.current = deletion.dialog !== null;
  }, [deletion.dialog, focusRow]);

  useEffect(() => {
    if (focusAfter === null) return;
    // Wait until the old row has left the list, then move focus on.
    if (matches.some((row) => row.name === focusAfter.gone)) return;
    if (!focusRow(focusAfter.target, focusAfter.control)) {
      searchRef.current?.focus();
    }
    setFocusAfter(null);
  }, [focusAfter, matches, focusRow]);

  const requestDelete = useCallback(
    (name: string) => {
      triggerKey.current = nameKey(name);
      void request(name);
    },
    [request],
  );

  const retryButton = (
    <button
      type="button"
      className="button button--secondary"
      disabled={refreshing}
      onClick={retry}
    >
      {t('common.retry')}
    </button>
  );

  const clearSearch = () => {
    setTerm('');
    searchRef.current?.focus();
  };

  return (
    <main className="app-main">
      <PageTitleBar title={t('manage.title')} />
      {view.kind !== 'unauthorized' &&
        view.kind !== 'forbidden' &&
        shell?.alerts}
      {view.kind === 'loading' && (
        <p role="status" aria-busy="true">
          {t('common.loading')}
        </p>
      )}
      {view.kind === 'localError' && (
        <p role="alert" className="error-text">
          {t('manage.localError')}
        </p>
      )}
      {view.kind === 'unauthorized' && (
        <p role="alert" className="error-text">
          {t('manage.unauthorized')}{' '}
          <Link to="/sign-in">{t('sync.signInLink')}</Link>
        </p>
      )}
      {view.kind === 'forbidden' && (
        <p role="alert" className="error-text">
          {t('manage.forbidden')}
        </p>
      )}
      {view.kind === 'empty' && <p role="status">{t('manage.empty')}</p>}
      {view.kind === 'unproven' && view.reason === 'offline' && (
        <p role="status">{t('manage.offlineUnproven')}</p>
      )}
      {view.kind === 'unproven' && view.reason === 'failed' && (
        <>
          <p role="alert" className="error-text">
            {t('manage.refreshFailedNoNames')}
          </p>
          {retryButton}
        </>
      )}
      {view.kind === 'names' && (
        <>
          {view.notice === 'offline' && (
            <p role="status" className="muted">
              {t('manage.offline')}
            </p>
          )}
          {view.notice === 'offlineNoCache' && (
            <p role="status" className="muted">
              {t('manage.offlineNoCache')}
            </p>
          )}
          {view.notice === 'stale' && (
            <div role="alert" className="manage-notice">
              <p className="error-text">{t('manage.stale')}</p>
              {retryButton}
            </div>
          )}
          {!online && <p className="muted">{t('manage.editOffline')}</p>}
          {mayBeCapped && (
            <p className="muted">
              {t('manage.capNotice', { count: SUGGESTIONS_SERVER_LIMIT })}
            </p>
          )}
          {localOnlyCount > 0 && (
            <p className="muted">{t('manage.partialNotice')}</p>
          )}
          <div className="manage-search">
            <div className="field">
              <label htmlFor={searchId}>{t('manage.search.label')}</label>
              <input
                ref={searchRef}
                id={searchId}
                type="search"
                autoComplete="off"
                value={term}
                onChange={(event) => setTerm(event.target.value)}
              />
            </div>
            {term !== '' && (
              <button
                type="button"
                className="button button--secondary"
                onClick={clearSearch}
              >
                {t('manage.search.clear')}
              </button>
            )}
          </div>
          <p role="status" aria-live="polite" aria-atomic="true">
            {term.trim() === ''
              ? t('manage.total', { count: names.length })
              : t('manage.results', {
                  count: names.length,
                  shown: matches.length,
                })}
          </p>
          {deletion.failure !== null && (
            <p role="alert" className="error-text">
              {deletion.failure}
            </p>
          )}
          <div ref={rowsRef}>
            {matches.length === 0 ? (
              <p>{t('manage.noMatch', { term: term.trim() })}</p>
            ) : (
              <ItemNameRows
                names={matches}
                offline={!online}
                busy={deletion.busy}
                onDelete={requestDelete}
                onRename={renaming.rename}
              />
            )}
          </div>
        </>
      )}
      <div aria-live="polite" aria-atomic="true" className="visually-hidden">
        {deletion.announcement}
      </div>
      <div aria-live="polite" aria-atomic="true" className="visually-hidden">
        {renaming.announcement}
      </div>
      {deletion.dialog !== null && (
        <NameDeleteDialog
          state={deletion.dialog}
          onConfirm={() => void deletion.confirm()}
          onClose={deletion.close}
          onNavigate={() => {
            triggerKey.current = null;
            deletion.close();
          }}
        />
      )}
    </main>
  );
}
