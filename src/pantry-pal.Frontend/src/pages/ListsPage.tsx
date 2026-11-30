import { useEffect, useId, useRef, useState } from 'react';
import * as addIcon from '@fortawesome/free-solid-svg-icons/faPlus';
import { useTranslation } from 'react-i18next';
import { useOutletContext } from 'react-router';
import { useListActions } from '../hooks/useListActions';
import { useListRecovery } from '../hooks/useListRecovery';
import { useLists } from '../hooks/useLists';
import { CreateListForm } from '../components/CreateListForm';
import { ListRecovery } from '../components/ListRecovery';
import { ListRow } from '../components/ListRow';
import type { ShellContext } from '../components/AppShell';

/** Home screen: the household's lists with counts and list creation. */
export function ListsPage() {
  const { t } = useTranslation();
  const shell = useOutletContext<ShellContext | null>();
  const { loaded, error, summaries } = useLists();
  const actions = useListActions();
  const reviews = useListRecovery();
  const [creating, setCreating] = useState(false);
  const formId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const lists = summaries.map((s) => s.list);
  // The resolved entry disappears, so focus moves to the heading just above the remaining ones.
  const resolve =
    (action: (key: string) => Promise<unknown>) => async (key: string) => {
      await action(key);
      headingRef.current?.focus();
    };

  useEffect(() => {
    if (creating && loaded && !error) inputRef.current?.focus();
  }, [creating, loaded, error]);

  return (
    <main className="app-main">
      {shell?.alerts}
      <div className="lists-title-bar">
        <h1 ref={headingRef} tabIndex={-1}>
          {t('lists.title')}
        </h1>
        {loaded && !error && (
          <button
            type="button"
            className="icon-button"
            aria-label={t('lists.create.open')}
            title={t('lists.create.open')}
            aria-expanded={creating}
            aria-controls={formId}
            onClick={() => setCreating((open) => !open)}
          >
            <svg
              viewBox={`0 0 ${addIcon.width} ${addIcon.height}`}
              width="20"
              height="20"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d={addIcon.svgPathData} />
            </svg>
          </button>
        )}
      </div>
      {!loaded && (
        <p role="status" aria-busy="true">
          {t('common.loading')}
        </p>
      )}
      {error && (
        <p role="alert" className="error-text">
          {t('lists.loadError')}
        </p>
      )}
      {loaded && !error && (
        <>
          <div id={formId} hidden={!creating}>
            <CreateListForm
              lists={lists}
              onCreate={actions.create}
              inputRef={inputRef}
            />
          </div>
          <ListRecovery
            entries={reviews}
            onDismiss={resolve(actions.dismissReview)}
            onResubmit={resolve(actions.resubmitReview)}
          />
          {summaries.length === 0 ? (
            <p>{t('lists.empty')}</p>
          ) : (
            <ul className="list-rows" aria-label={t('lists.title')}>
              {summaries.map(({ list, remaining }) => (
                <ListRow key={list.id} list={list} remaining={remaining} />
              ))}
            </ul>
          )}
        </>
      )}
    </main>
  );
}
