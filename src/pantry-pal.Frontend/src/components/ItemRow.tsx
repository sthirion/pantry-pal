import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { displayName } from '@pantry-pal/shared';
import type { ListItem } from '@pantry-pal/shared';
import { useRowDrag } from '../hooks/useRowDrag';
import { ITEM_NAME_MAX, validateItemRename } from '../services/itemsView';
import type { MoveDirection, RowControls } from '../services/ordering';

interface Props {
  item: ListItem;
  allItems: readonly ListItem[];
  highlighted: boolean;
  onToggle: (item: ListItem) => Promise<unknown>;
  onRename: (item: ListItem, name: string) => Promise<unknown>;
  /** Sets the favourite flag the member chose in the menu (the opposite of the row's current state). */
  onFavorite: (item: ListItem, favorite: boolean) => Promise<unknown>;
  onDelete: (item: ListItem) => Promise<unknown>;
  /** Called when the inline editor opens or closes; not called when the row unmounts. */
  onEditingChange?: (itemId: string, editing: boolean) => void;
  /** Omitted for a row that cannot be reordered, such as a crossed-off one. */
  move?: RowControls<ListItem>;
}

type Mode = 'view' | 'rename';

export function ItemRow({
  item,
  allItems,
  highlighted,
  onToggle,
  onRename,
  onFavorite,
  onDelete,
  onEditingChange,
  move,
}: Props) {
  const { t } = useTranslation();
  const [mode, setMode] = useState<Mode>('view');
  const [menuOpen, setMenuOpen] = useState(false);
  const [name, setName] = useState(item.name);
  const [error, setError] = useState<string | null>(null);
  const inputId = useId();
  const errorId = useId();
  const menuId = useId();
  const stateId = useId();
  const favoriteId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const menuTriggerRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  // The favourite value the member asked for while the menu trigger still has to get its focus back.
  const focusAfterFavorite = useRef<boolean | null>(null);
  // Set while a Move up / Move down waits for the row to render at its new place.
  const focusAfterMove = useRef(false);
  const crossedOff = item.crossedOffAt !== null;
  const {
    rowProps,
    handleRef: toggleRef,
    dragging,
  } = useRowDrag<HTMLButtonElement>({
    id: item.id,
    kind: 'item',
    favorite: item.favorite,
    enabled: move !== undefined && mode === 'view',
    onDrop: (sourceId, targetId) => move?.onDrop(sourceId, targetId),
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
      menuTriggerRef.current?.focus();
    }
  }, [item.favorite]);

  // Re-sorting moves the row's DOM node, which drops focus, so the menu trigger takes it back.
  useEffect(() => {
    if (focusAfterMove.current) {
      focusAfterMove.current = false;
      menuTriggerRef.current?.focus();
    }
  }, [item.position]);

  const step = async (direction: MoveDirection) => {
    if (!move) return;
    focusAfterMove.current = true;
    setMenuOpen(false);
    menuTriggerRef.current?.focus();
    if (!(await move.onStep(item, direction))) focusAfterMove.current = false;
  };

  const toggleFavorite = async () => {
    const favorite = !item.favorite;
    focusAfterFavorite.current = favorite;
    setMenuOpen(false);
    menuTriggerRef.current?.focus();
    try {
      await onFavorite(item, favorite);
    } catch {
      // The page reports the failure; the row only stops waiting for a change that did not happen.
      focusAfterFavorite.current = null;
    }
  };

  const closeEditor = () => {
    returnFocus.current = true;
    setMode('view');
  };

  const startRename = () => {
    setName(item.name);
    setError(null);
    setMenuOpen(false);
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
    const next = displayName(name);
    if (next !== item.name) await onRename(item, next);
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
        aria-describedby={
          [crossedOff && stateId, item.favorite && favoriteId]
            .filter(Boolean)
            .join(' ') || undefined
        }
        aria-label={t(crossedOff ? 'items.restore' : 'items.crossOff', {
          name: item.name,
        })}
        onClick={() => void onToggle(item)}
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
        {highlighted && (
          <span role="status" className="muted">
            {t('items.alreadyOnList')}
          </span>
        )}
      </button>
      <button
        type="button"
        ref={menuTriggerRef}
        className="button button--secondary"
        aria-haspopup="true"
        aria-expanded={menuOpen}
        aria-controls={menuOpen ? menuId : undefined}
        aria-label={t('items.menu.button', { name: item.name })}
        onClick={() => setMenuOpen((open) => !open)}
      >
        ⋯
      </button>
      {menuOpen && (
        <div id={menuId} className="list-row__actions">
          <button
            type="button"
            className="button button--secondary"
            onClick={startRename}
          >
            {t('items.rename.short')}
          </button>
          <button
            type="button"
            className="button button--secondary"
            onClick={() => void toggleFavorite()}
          >
            {t(item.favorite ? 'items.favorite.remove' : 'items.favorite.add')}
          </button>
          {move && (
            <>
              <button
                type="button"
                className="button button--secondary"
                disabled={!move.canMoveUp}
                onClick={() => void step('up')}
              >
                {t('items.move.up')}
              </button>
              <button
                type="button"
                className="button button--secondary"
                disabled={!move.canMoveDown}
                onClick={() => void step('down')}
              >
                {t('items.move.down')}
              </button>
            </>
          )}
          <button
            type="button"
            className="button button--secondary"
            onClick={() => void onDelete(item)}
          >
            {t('items.delete.short')}
          </button>
        </div>
      )}
    </li>
  );
}
