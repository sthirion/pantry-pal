import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import * as addIcon from '@fortawesome/free-solid-svg-icons/faPlus';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useListActions } from '../hooks/useListActions';
import type { ListsState } from '../hooks/useLists';
import { useRowReorder } from '../hooks/useRowReorder';
import { CreateListForm } from './CreateListForm';
import { ListRow } from './ListRow';

interface Props {
  readonly state: ListsState;
  readonly selectedId?: string;
  readonly headingRef?: RefObject<HTMLHeadingElement | null>;
  readonly headingId?: string;
}

/** The household's lists with counts and list creation; the body of the lists screen and the wide left pane. */
export function ListsBrowser({
  state,
  selectedId,
  headingRef,
  headingId,
}: Props) {
  const { t } = useTranslation();
  const { loaded, error, summaries } = state;
  const actions = useListActions();
  const [creating, setCreating] = useState(false);
  const [mobile, setMobile] = useState(
    () => window.matchMedia?.('(max-width: 600px)').matches ?? false,
  );
  const formId = useId();
  const dialogTitleId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const addRef = useRef<HTMLButtonElement>(null);
  const dialogRef = useRef<HTMLDialogElement>(null);
  const lists = summaries.map((s) => s.list);
  const reorder = useRowReorder(lists, actions.move, {
    moved: (list, place, count) =>
      t('lists.move.moved', { name: list.name, position: place, count }),
    failed: (list) => t('lists.move.failed', { name: list.name }),
  });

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
    <>
      <div className="lists-title-bar">
        <h1
          id={headingId}
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
        >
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
      <p className="manage-link">
        <Link to="/manage-items" tabIndex={0}>
          {t('lists.manage')}
        </Link>
      </p>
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
          {summaries.length === 0 ? (
            <p>{t('lists.empty')}</p>
          ) : (
            <ul className="list-rows" aria-label={t('lists.title')}>
              {summaries.map(({ list, remaining }) => (
                <ListRow
                  key={list.id}
                  list={list}
                  remaining={remaining}
                  selected={list.id === selectedId}
                  move={{
                    canMoveUp: reorder.canStep(list, 'up'),
                    canMoveDown: reorder.canStep(list, 'down'),
                    onStep: reorder.step,
                    onDrop: (sourceId, targetId) =>
                      void reorder.drop(sourceId, targetId),
                  }}
                />
              ))}
            </ul>
          )}
          <p role="status" aria-live="polite" className="visually-hidden">
            {reorder.status}
          </p>
          {reorder.failure && (
            <p role="alert" className="error-text">
              {reorder.failure}
            </p>
          )}
        </>
      )}
    </>
  );
}
