import { useTranslation } from 'react-i18next';
import type { RefObject } from 'react';
import { useListActions } from '../hooks/useListActions';
import type { ListsState } from '../hooks/useLists';
import { useRowReorder } from '../hooks/useRowReorder';
import { useStuck } from '../hooks/useStuck';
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
  const { sentinelRef, stuck } = useStuck<HTMLDivElement>();
  const lists = summaries.map((s) => s.list);
  const reorder = useRowReorder(lists, actions.move, {
    moved: (list, place, count) =>
      t('lists.move.moved', { name: list.name, position: place, count }),
    failed: (list) => t('lists.move.failed', { name: list.name }),
  });

  return (
    <>
      <div ref={sentinelRef} className="stuck-sentinel" aria-hidden="true" />
      <div
        className={
          stuck ? 'lists-title-bar lists-title-bar--stuck' : 'lists-title-bar'
        }
      >
        <h1
          id={headingId}
          ref={headingRef}
          tabIndex={headingRef ? -1 : undefined}
        >
          {t('lists.title')}
        </h1>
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
          <CreateListForm lists={lists} onCreate={actions.create} />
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
