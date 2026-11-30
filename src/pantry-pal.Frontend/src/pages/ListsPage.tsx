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
  const [mobile, setMobile] = useState(
    () => window.matchMedia?.('(max-width: 600px)').matches ?? false,
  );
  const formId = useId();
  const dialogTitleId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const lists = summaries.map((s) => s.list);
  // The resolved entry disappears, so focus moves to the heading just above the remaining ones.
  const resolve =
    (action: (key: string) => Promise<unknown>) => async (key: string) => {
      await action(key);
      headingRef.current?.focus();
    };

  useEffect(() => {
    const query = window.matchMedia?.('(max-width: 600px)');
    if (!query) return;
    const update = () => setMobile(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  useEffect(() => {
    if (!creating || !loaded || error) return;
    const dialog = mobile ? dialogRef.current : null;
    dialog?.showModal();
    inputRef.current?.focus();
    return () => dialog?.close();
  }, [creating, loaded, error, mobile]);

  const closeForm = () => {
    dialogRef.current?.close();
    setCreating(false);
    addRef.current?.focus();
  };

  const form = (
    <CreateListForm
      lists={lists}
      onCreate={actions.create}
      inputRef={inputRef}
      onCreated={mobile ? closeForm : undefined}
      onCancel={mobile ? closeForm : undefined}
    />
  );

  return (
    <main className="app-main">
      {shell?.alerts}
      <div className="lists-title-bar">
        <h1 ref={headingRef} tabIndex={-1}>
          {t('lists.title')}
        </h1>
        {loaded && !error && (
          <button
            ref={addRef}
            type="button"
            className="icon-button"
            aria-label={t('lists.create.open')}
            title={t('lists.create.open')}
            aria-expanded={creating}
            aria-controls={formId}
            aria-haspopup={mobile ? 'dialog' : undefined}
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
          {mobile ? (
            <dialog
              ref={dialogRef}
              id={formId}
              className="create-list-dialog"
              aria-labelledby={dialogTitleId}
              onCancel={(event) => {
                event.preventDefault();
                closeForm();
              }}
            >
              <h2 id={dialogTitleId}>{t('lists.create.open')}</h2>
              {form}
            </dialog>
          ) : (
            <div id={formId} hidden={!creating}>
              {form}
            </div>
          )}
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
