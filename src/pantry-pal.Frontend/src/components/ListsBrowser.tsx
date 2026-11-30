import { useEffect, useId, useRef, useState } from 'react';
import type { RefObject } from 'react';
import * as addIcon from '@fortawesome/free-solid-svg-icons/faPlus';
import { useTranslation } from 'react-i18next';
import { useListActions } from '../hooks/useListActions';
import type { ListsState } from '../hooks/useLists';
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
  const formId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const lists = summaries.map((s) => s.list);

  useEffect(() => {
    if (creating && loaded && !error) inputRef.current?.focus();
  }, [creating, loaded, error]);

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
                />
              ))}
            </ul>
          )}
        </>
      )}
    </>
  );
}
