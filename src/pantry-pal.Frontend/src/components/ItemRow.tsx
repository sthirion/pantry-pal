import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { displayName, isNameChange, titleCaseName } from '@pantry-pal/shared';
import type { ItemTransferAction, ListItem } from '@pantry-pal/shared';
import type { DestinationList, ItemLock } from '../hooks/useTransfers';
import { useDismissiblePopup } from '../hooks/useDismissiblePopup';
import { useRowDrag } from '../hooks/useRowDrag';
import { useSaveFailure } from '../hooks/useSaveFailure';
import { ITEM_NAME_MAX, validateItemRename } from '../services/itemsView';
import type { MoveDirection, RowControls } from '../services/ordering';
import { FlyoutMenu } from './FlyoutMenu';
import { NotSavedAlert } from './NotSavedAlert';
import { TransferChooser } from './TransferChooser';

/** Copy and move to another list; omitted where an item cannot be transferred. */
export interface TransferControls {
  destinations: readonly DestinationList[];
  status: 'loading' | 'ready' | 'error';
  onRetry: () => void;
  /** Set while a transfer holds this row: it cannot be changed until the transfer is settled. */
  lock?: ItemLock;
  onTransfer: (
    item: ListItem,
    action: ItemTransferAction,
    destinationListId: string,
  ) => Promise<unknown>;
}

interface Props {
  item: ListItem;
  allItems: readonly ListItem[];
  highlighted: boolean;
  /** False when the highlight only marks where the member landed, so the "already on the list" note is left out. */
  highlightNote?: boolean;
  onToggle: (item: ListItem) => Promise<unknown>;
  onRename: (item: ListItem, name: string) => Promise<unknown>;
  /** Sets the favourite flag the member chose in the menu (the opposite of the row's current state). */
  onFavorite: (item: ListItem, favorite: boolean) => Promise<unknown>;
  onDelete: (item: ListItem) => Promise<unknown>;
  /** Called when the inline editor opens or closes; not called when the row unmounts. */
  onEditingChange?: (itemId: string, editing: boolean) => void;
  /** Omitted for a row that cannot be reordered, such as a crossed-off one. */
  move?: RowControls<ListItem>;
  transfer?: TransferControls;
}

type Mode = 'view' | 'rename';

export function ItemRow({
  item,
  allItems,
  highlighted,
  highlightNote = true,
  onToggle,
  onRename,
  onFavorite,
  onDelete,
  onEditingChange,
  move,
  transfer,
}: Props) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>('view');
  const menu = useDismissiblePopup();
  const save = useSaveFailure<'row'>();
  const [chooser, setChooser] = useState<ItemTransferAction | null>(null);
  const [name, setName] = useState(item.name);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const errorId = useId();
  const stateId = useId();
  const favoriteId = useId();
  const lockId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const returnFocus = useRef(false);
  // The favourite value the member asked for while the menu trigger still has to get its focus back.
  const focusAfterFavorite = useRef<boolean | null>(null);
  // Set while a Move up / Move down waits for the row to render at its new place.
  const focusAfterMove = useRef(false);
  const crossedOff = item.crossedOffAt !== null;
  const lock = transfer?.lock;
  const transferLocked = lock !== undefined;
  const recoveryLocked = lock?.review === true;
  const {
    rowProps,
    handleRef: toggleRef,
    dragging,
  } = useRowDrag<HTMLButtonElement>({
    id: item.id,
    kind: 'item',
    favorite: item.favorite,
    enabled: move !== undefined && mode === 'view' && !recoveryLocked,
    onDrop: (sourceId, targetId) => {
      save.reset();
      move?.onDrop(sourceId, targetId);
    },
  });

  useEffect(() => {
    onEditingChange?.(item.id, mode === 'rename');
  }, [item.id, mode, onEditingChange]);

  // Focus moves once the row is back in view mode, whatever the item prop does meanwhile.
  useEffect(() => {
    if (mode === 'rename') {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (returnFocus.current) {
      returnFocus.current = false;
      toggleRef.current?.focus();
    }
  }, [mode]);

  // The row can move when the favourite changes (re-sorting remounts its DOM node, which drops focus),
  // so the menu trigger takes focus again once the new state is rendered.
  useEffect(() => {
    if (focusAfterFavorite.current === item.favorite) {
      focusAfterFavorite.current = null;
      menu.triggerRef.current?.focus();
    }
  }, [item.favorite, menu.triggerRef]);

  // Re-sorting moves the row's DOM node, which drops focus, so the menu trigger takes it back.
  useEffect(() => {
    if (focusAfterMove.current) {
      focusAfterMove.current = false;
      menu.triggerRef.current?.focus();
    }
  }, [item.position, menu.triggerRef]);

  const step = async (direction: MoveDirection) => {
    if (!move) return;
    save.reset();
    focusAfterMove.current = true;
    menu.close(true);
    if (!(await move.onStep(item, direction))) focusAfterMove.current = false;
  };

  const toggleFavorite = async () => {
    const favorite = !item.favorite;
    save.reset();
    focusAfterFavorite.current = favorite;
    menu.close(true);
    try {
      await onFavorite(item, favorite);
    } catch {
      // The page reports the failure; the row only stops waiting for a change that did not happen.
      focusAfterFavorite.current = null;
    }
  };

  const remove = async () => {
    if (!(await save.attempt('row', () => onDelete(item)))) menu.close(true);
  };

  const closeEditor = () => {
    save.reset();
    returnFocus.current = true;
    setMode('view');
  };

  const openChooser = (action: ItemTransferAction) => {
    save.reset();
    menu.close(false);
    setChooser(action);
  };

  const closeChooser = () => {
    setChooser(null);
    menu.triggerRef.current?.focus();
  };

  const startRename = () => {
    setName(item.name);
    setError(null);
    save.reset();
    menu.close(false);
    setMode('rename');
  };

  const submitRename = async (event: FormEvent) => {
    event.preventDefault();
    const problem = validateItemRename(name, allItems, item.id);
    if (problem) {
      setError(t(`items.errors.${problem}`, { max: ITEM_NAME_MAX }));
      return;
    }
    setError(null);
    // Only a typed difference from the stored text is a rename; it is sent title-cased.
    if (
      isNameChange(item.name, displayName(name)) &&
      !(await save.attempt('row', () => onRename(item, titleCaseName(name))))
    ) {
      return;
    }
    closeEditor();
  };

  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    closeEditor();
  };

  if (mode === 'rename') {
    return (
      <li className="list-row">
        <form
          className="list-row__edit"
          onSubmit={submitRename}
          onKeyDown={cancelOnEscape}
          noValidate
        >
          <label htmlFor={inputId} className="visually-hidden">
            {t('items.rename.label', { name: item.name })}
          </label>
          <input
            id={inputId}
            ref={inputRef}
            type="text"
            autoComplete="off"
            value={name}
            aria-invalid={error !== null}
            aria-describedby={error ? errorId : undefined}
            onChange={(e) => setName(e.target.value)}
          />
          {error && (
            <p id={errorId} role="alert" className="error-text">
              {error}
            </p>
          )}
          {save.failed && <NotSavedAlert />}
          <div className="list-row__actions">
            <button type="submit" className="button">
              {t('items.rename.save')}
            </button>
            <button
              type="button"
              className="button button--secondary"
              onClick={closeEditor}
            >
              {t('items.cancel')}
            </button>
          </div>
        </form>
      </li>
    );
  }

  const className = [
    'list-row',
    'item-row',
    crossedOff ? 'item-row--crossed' : '',
    highlighted ? 'item-row--highlight' : '',
    transferLocked ? 'item-row--locked' : '',
    dragging ? 'list-row--dragging' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <li className={className} {...(move ? rowProps : undefined)}>
      <button
        type="button"
        ref={toggleRef}
        data-item-id={item.id}
        className="item-row__toggle"
        aria-pressed={crossedOff}
        aria-disabled={recoveryLocked || undefined}
        aria-describedby={
          [
            crossedOff && stateId,
            item.favorite && favoriteId,
            transferLocked && lockId,
          ]
            .filter(Boolean)
            .join(' ') || undefined
        }
        aria-label={t(crossedOff ? 'items.restore' : 'items.crossOff', {
          name: item.name,
        })}
        onClick={() => {
          if (!recoveryLocked) void save.attempt('row', () => onToggle(item));
        }}
      >
        <span className="item-row__main">
          {item.favorite && (
            <span aria-hidden="true" className="item-row__star">
              {'\u2605'}
            </span>
          )}
          <span className="item-row__name">{item.name}</span>
        </span>
        {crossedOff && (
          <span id={stateId} className="visually-hidden">
            {t('items.crossedOffState')}
          </span>
        )}
        {item.favorite && (
          <span id={favoriteId} className="visually-hidden">
            {t('items.favoriteState')}
          </span>
        )}
        {highlighted && highlightNote && (
          <span role="status" className="muted">
            {t('items.alreadyOnList')}
          </span>
        )}
      </button>
      <FlyoutMenu
        menu={menu}
        triggerClassName="icon-button"
        label={t('items.menu.button', { name: item.name })}
        trigger={<span aria-hidden="true">{'\u22EF'}</span>}
        inert={recoveryLocked}
        describedBy={transferLocked ? lockId : undefined}
      >
        <button
          type="button"
          role="menuitem"
          className="flyout__item"
          onClick={startRename}
        >
          {t('items.rename.short')}
        </button>
        <button
          type="button"
          role="menuitem"
          className="flyout__item"
          onClick={() => void toggleFavorite()}
        >
          {t(item.favorite ? 'items.favorite.remove' : 'items.favorite.add')}
        </button>
        {move && (
          <>
            <button
              type="button"
              role="menuitem"
              className="flyout__item"
              disabled={!move.canMoveUp}
              onClick={() => void step('up')}
            >
              {t('items.move.up')}
            </button>
            <button
              type="button"
              role="menuitem"
              className="flyout__item"
              disabled={!move.canMoveDown}
              onClick={() => void step('down')}
            >
              {t('items.move.down')}
            </button>
          </>
        )}
        {transfer && !transferLocked && (
          <>
            <button
              type="button"
              role="menuitem"
              className="flyout__item"
              aria-label={t('items.transfer.copy.label', { name: item.name })}
              onClick={() => openChooser('copy')}
            >
              {t('items.transfer.copy.short')}
            </button>
            <button
              type="button"
              role="menuitem"
              className="flyout__item"
              aria-label={t('items.transfer.move.label', { name: item.name })}
              onClick={() => openChooser('move')}
            >
              {t('items.transfer.move.short')}
            </button>
          </>
        )}
        <div role="separator" className="flyout__separator" />
        <button
          type="button"
          role="menuitem"
          className="flyout__item flyout__item--danger"
          onClick={() => void remove()}
        >
          {t('items.delete.short')}
        </button>
      </FlyoutMenu>
      {save.failed && <NotSavedAlert className="row-save-error" />}
      {lock && (
        <p id={lockId} role="status" className="muted item-row__lock">
          {t(
            lock.review
              ? 'items.transfer.lock.review'
              : `items.transfer.lock.${lock.role}.${lock.action}`,
            { list: lock.listName ?? t('items.transfer.unnamedList') },
          )}
        </p>
      )}
      {chooser && transfer && !transferLocked && (
        <TransferChooser
          item={item}
          action={chooser}
          destinations={transfer.destinations}
          status={transfer.status}
          onRetry={transfer.onRetry}
          onConfirm={async (destinationListId) => {
            await transfer.onTransfer(item, chooser, destinationListId);
            closeChooser();
          }}
          onCancel={closeChooser}
        />
      )}
    </li>
  );
}
