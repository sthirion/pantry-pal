import { useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import {
  useLocation,
  useNavigate,
  useOutletContext,
  useParams,
} from 'react-router';
import { nameKey } from '@pantry-pal/shared';
import type { ListItem } from '@pantry-pal/shared';
import { AddItemForm } from '../components/AddItemForm';
import { ClearCrossedOff } from '../components/ClearCrossedOff';
import { ItemRecovery } from '../components/ItemRecovery';
import { ItemRow } from '../components/ItemRow';
import { ListRecovery } from '../components/ListRecovery';
import { ListTitleBar } from '../components/ListTitleBar';
import { TransferRecovery } from '../components/TransferRecovery';
import type { ShellContext } from '../components/AppShell';
import { useItemActions } from '../hooks/useItemActions';
import { useDeletedWhileEditing } from '../hooks/useDeletedWhileEditing';
import { useItemRecovery } from '../hooks/useItemRecovery';
import { useListItems } from '../hooks/useListItems';
import { useListActions } from '../hooks/useListActions';
import { useListRecovery } from '../hooks/useListRecovery';
import { useLists } from '../hooks/useLists';
import { useRowReorder } from '../hooks/useRowReorder';
import { useTransfers } from '../hooks/useTransfers';
import { useWakeLock } from '../hooks/useWakeLock';
import { splitItems } from '../services/itemsView';

interface OpenListProps {
  readonly listId: string;
  readonly alerts?: ReactNode;
  /** Shown beside the lists: no Back link, and the lists pane owns the lists load error. */
  readonly embedded?: boolean;
  readonly onDeleted?: () => void;
}

/** One list: the add field, active items, the crossed-off section, and clear crossed off. */
export function ItemsPage() {
  const { listId = '' } = useParams();
  const shell = useOutletContext<ShellContext | null>();
  return (
    <main className="app-main app-main--items">
      <OpenList listId={listId} alerts={shell?.alerts} />
    </main>
  );
}

export function OpenList({
  listId,
  alerts,
  embedded = false,
  onDeleted,
}: OpenListProps) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { loaded, error, list, items } = useListItems(listId);
  const actions = useItemActions(listId);
  const listActions = useListActions();
  const lists = useLists();
  const recovery = useItemRecovery(listId);
  const listReviews = useListRecovery(listId);
  const transfers = useTransfers(listId);
  const headingRef = useRef<HTMLHeadingElement>(null);
  useWakeLock();
  const [highlightedId, setHighlightedId] = useState<string | null>(null);
  // Set when the highlight came from a Manage items link rather than from adding a duplicate.
  const [highlightFromLink, setHighlightFromLink] = useState(false);
  const location = useLocation();
  const highlightName = (location.state as { highlightName?: unknown } | null)
    ?.highlightName;
  const handledHighlight = useRef<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [favoriteError, setFavoriteError] = useState('');
  const { active, crossedOff } = useMemo(() => splitItems(items), [items]);
  const transfersToReview = transfers.transfers.filter(
    (transfer) => transfer.blocked && transfer.sourceListId === listId,
  );
  const incoming = transfers.transfers.filter(
    (transfer) => !transfer.blocked && transfer.destinationListId === listId,
  ).length;
  const clearable = crossedOff.filter(
    (item) => !transfers.locks.get(item.id)?.review,
  );
  const reorder = useRowReorder(active, actions.move, {
    moved: (item, place, count) =>
      t('items.move.moved', { name: item.name, position: place, count }),
    failed: (item) => t('items.move.failed', { name: item.name }),
  });
  const orderedIds = useMemo(
    () => [...active, ...crossedOff].map((item) => item.id),
    [active, crossedOff],
  );
  const editing = useDeletedWhileEditing(
    orderedIds,
    loaded && !error && list !== null,
    headingRef,
  );
  // The resolved entry disappears, so focus moves to the heading just above the remaining ones.
  const resolve =
    <A extends unknown[]>(action: (...args: A) => Promise<unknown>) =>
    async (...args: A) => {
      await action(...args);
      headingRef.current?.focus();
    };

  // Arriving from Manage items highlights the item that keeps its name from being deleted.
  useEffect(() => {
    if (!loaded || error || typeof highlightName !== 'string') return;
    const handled = `${listId}:${highlightName}`;
    if (handledHighlight.current === handled) return;
    const wanted = nameKey(highlightName);
    const match = items.find((item) => nameKey(item.name) === wanted);
    if (match === undefined) return;
    handledHighlight.current = handled;
    setHighlightFromLink(true);
    setHighlightedId(match.id);
    document
      .querySelector(`[data-item-id="${match.id}"]`)
      ?.scrollIntoView?.({ block: 'center' });
  }, [loaded, error, highlightName, listId, items]);

  const toggle = (item: ListItem) => {
    setHighlightedId(null);
    editing.dismiss();
    return actions.update(item.id, item.name, item.crossedOffAt === null);
  };
  const rename = (item: ListItem, name: string) =>
    actions.update(item.id, name, item.crossedOffAt !== null);
  const favorite = async (item: ListItem, value: boolean) => {
    setHighlightedId(null);
    editing.dismiss();
    setFavoriteError('');
    try {
      await actions.setFavorite(item.id, value);
    } catch (error) {
      setAnnouncement('');
      setFavoriteError(t('items.favorite.failed', { name: item.name }));
      throw error;
    }
    setAnnouncement(
      t(value ? 'items.favorite.added' : 'items.favorite.removed', {
        name: item.name,
      }),
    );
  };

  const renderRow = (item: ListItem, reorderable: boolean) => (
    <ItemRow
      key={item.id}
      item={item}
      allItems={items}
      highlighted={item.id === highlightedId}
      highlightNote={!highlightFromLink}
      onToggle={toggle}
      onRename={rename}
      onFavorite={favorite}
      onDelete={(target) => actions.remove(target.id)}
      onEditingChange={editing.onEditingChange}
      transfer={{
        destinations: transfers.destinations,
        status: transfers.status,
        onRetry: transfers.retry,
        lock: transfers.locks.get(item.id),
        onTransfer: (target, action, destinationListId) => {
          setHighlightedId(null);
          editing.dismiss();
          return actions.transfer(target.id, action, destinationListId);
        },
      }}
      move={
        reorderable
          ? {
              canMoveUp: reorder.canStep(item, 'up'),
              canMoveDown: reorder.canStep(item, 'down'),
              onStep: reorder.step,
              onDrop: (sourceId, targetId) =>
                void reorder.drop(sourceId, targetId),
            }
          : undefined
      }
    />
  );

  return (
    <>
      <ListTitleBar
        name={loaded && !error ? list?.name : undefined}
        headingRef={headingRef}
        showBack={!embedded}
        actions={
          loaded && !error && list && lists.loaded && !lists.error
            ? {
                list,
                allLists: lists.summaries.map((summary) => summary.list),
                itemCount: items.length,
                onRename: (name) => listActions.rename(listId, name),
                onSetFavorite: (favorite) =>
                  listActions.setFavorite(listId, favorite),
                onSetColor: (color) => listActions.setColor(listId, color),
                onDelete: async () => {
                  await listActions.remove(listId);
                  navigate('/lists', { replace: true });
                  onDeleted?.();
                },
              }
            : undefined
        }
      />
      {alerts}
      {lists.error && !embedded && (
        <p role="alert" className="error-text">
          {t('lists.loadError')}
        </p>
      )}
      {!loaded && (
        <p role="status" aria-busy="true">
          {t('common.loading')}
        </p>
      )}
      {error && (
        <p role="alert" className="error-text">
          {t('items.loadError')}
        </p>
      )}
      {loaded && !error && list === null && (
        <p role="alert">{t('items.notFound')}</p>
      )}
      {loaded && !error && list !== null && (
        <>
          {editing.deleted && (
            <p role="alert">{t('items.deletedWhileEditing')}</p>
          )}
          <ListRecovery
            entries={listReviews}
            onDismiss={resolve(listActions.dismissReview)}
            onResubmit={resolve(listActions.resubmitReview)}
          />
          <ItemRecovery
            conflicts={recovery.conflicts}
            blocked={recovery.blocked}
            onKeepServer={resolve(actions.keepServerValues)}
            onUseMine={resolve(actions.resubmitAttemptedValues)}
            onDiscard={resolve(actions.discardBlockedEdit)}
            onRetry={resolve(actions.resubmitBlockedEdit)}
          />
          <TransferRecovery
            transfers={transfersToReview}
            onDiscard={resolve(actions.discardTransfer)}
            onRetry={actions.retryTransfer}
            onKeepEdits={resolve(actions.keepTransferEdits)}
            onRevertEffect={resolve(actions.revertTransferEffect)}
          />
          {incoming > 0 && (
            <p role="status" className="muted">
              {t('items.transfer.incoming', { count: incoming })}
            </p>
          )}
          <p role="status" aria-live="polite" className="visually-hidden">
            {announcement}
          </p>
          {favoriteError && (
            <p role="alert" className="error-text">
              {favoriteError}
            </p>
          )}
          <p role="status" aria-live="polite" className="visually-hidden">
            {reorder.status}
          </p>
          {reorder.failure && (
            <p role="alert" className="error-text">
              {reorder.failure}
            </p>
          )}
          <AddItemForm
            items={items}
            onAdd={actions.add}
            onRestore={(item) =>
              transfers.locks.get(item.id)?.review
                ? Promise.resolve()
                : actions.update(item.id, item.name, false)
            }
            onHighlight={(id) => {
              setHighlightFromLink(false);
              setHighlightedId(id);
            }}
          />
          {active.length === 0 && crossedOff.length === 0 && (
            <p>{t('items.empty')}</p>
          )}
          {active.length > 0 && (
            <ul className="list-rows" aria-label={t('items.activeSection')}>
              {active.map((item) => renderRow(item, true))}
            </ul>
          )}
          {crossedOff.length > 0 && (
            <section aria-labelledby="crossed-off-heading">
              <ClearCrossedOff
                count={clearable.length}
                headingId="crossed-off-heading"
                title={t('items.crossedOffSection')}
                onConfirm={actions.clearCrossedOff}
              />
              <ul
                className="list-rows"
                aria-label={t('items.crossedOffSection')}
              >
                {crossedOff.map((item) => renderRow(item, false))}
              </ul>
            </section>
          )}
        </>
      )}
    </>
  );
}
