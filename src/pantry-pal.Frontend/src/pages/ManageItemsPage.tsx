import { useId, useMemo, useRef, useState } from 'react';
import * as backIcon from '@fortawesome/free-solid-svg-icons/faChevronLeft';
import { useTranslation } from 'react-i18next';
import { Link, useOutletContext } from 'react-router';
import type { ShellContext } from '../components/AppShell';
import { NamesTable } from '../components/NamesTable';
import { useManageNames } from '../hooks/useManageNames';
import { createLastUsedFormatter, filterNames } from '../services/manageNames';
import { SUGGESTIONS_SERVER_LIMIT } from '../services/suggestions';

/** Read-only page listing every item name the household and this device know, with search. */
export function ManageItemsPage() {
  const { t } = useTranslation();
  const shell = useOutletContext<ShellContext | null>();
  const { view, names, localOnlyCount, mayBeCapped, refreshing, retry } =
    useManageNames();
  const [term, setTerm] = useState('');
  const searchId = useId();
  const searchRef = useRef<HTMLInputElement>(null);
  const formatDate = useMemo(() => createLastUsedFormatter(), []);
  const matches = useMemo(() => filterNames(names, term), [names, term]);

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
      <div className="manage-title-bar">
        <Link
          to="/lists"
          className="items-title-bar__back"
          aria-label={t('items.back')}
        >
          <svg
            viewBox={`0 0 ${backIcon.width} ${backIcon.height}`}
            width="15"
            height="24"
            fill="currentColor"
            aria-hidden="true"
          >
            <path d={backIcon.svgPathData} />
          </svg>
        </Link>
        <h1>{t('manage.title')}</h1>
      </div>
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
          {matches.length === 0 ? (
            <p>{t('manage.noMatch', { term: term.trim() })}</p>
          ) : (
            <NamesTable names={matches} formatDate={formatDate} />
          )}
        </>
      )}
    </main>
  );
}
