import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ShoppingList } from '@pantry-pal/shared';
import { useDismissiblePopup } from '../hooks/useDismissiblePopup';
import { useRowDrag } from '../hooks/useRowDrag';
import { tintClasses } from '../services/listsView';
import type { MoveDirection, RowControls } from '../services/ordering';
import { FlyoutMenu } from './FlyoutMenu';

interface Props {
  readonly list: ShoppingList;
  readonly remaining: number;
  readonly selected?: boolean;
  /** Reordering: a Reorder menu with Move up / Move down, and drag and drop. */
  readonly move?: RowControls<ShoppingList>;
}

export function ListRow({ list, remaining, selected = false, move }: Props) {
  const { t } = useTranslation();
  const tint = tintClasses(list.color);
  const menu = useDismissiblePopup();
  // Set while a Move up / Move down waits for the row to render at its new place.
  const focusAfterMove = useRef(false);
  const {
    rowProps,
    handleRef: linkRef,
    dragging,
  } = useRowDrag<HTMLAnchorElement>({
    id: list.id,
    kind: 'list',
    favorite: list.favorite,
    enabled: move !== undefined,
    onDrop: (sourceId, targetId) => move?.onDrop(sourceId, targetId),
  });

  // Re-sorting moves the row's DOM node, which drops focus, so the menu trigger takes it back.
  useEffect(() => {
    if (focusAfterMove.current) {
      focusAfterMove.current = false;
      menu.triggerRef.current?.focus();
    }
  }, [list.position, menu.triggerRef]);

  const step = async (direction: MoveDirection) => {
    if (!move) return;
    focusAfterMove.current = true;
    menu.close(true);
    if (!(await move.onStep(list, direction))) focusAfterMove.current = false;
  };

  const className = [
    tint ? `list-row ${tint}` : 'list-row',
    'list-row--list',
    selected ? 'list-row--selected' : '',
    dragging ? 'list-row--dragging' : '',
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <li className={className} {...(move ? rowProps : undefined)}>
      <Link
        ref={linkRef}
        to={`/lists/${list.id}`}
        className="list-row__link"
        aria-current={selected ? 'page' : undefined}
        tabIndex={0}
        // A link drags its URL; the row is dragged instead, as for items.
        draggable={move ? false : undefined}
      >
        <span className="list-row__name">{list.name}</span>{' '}
        {list.favorite && (
          <>
            <span className="list-row__star" aria-hidden="true">
              ★
            </span>
            <span className="visually-hidden">
              {t('lists.favorite.label')}
            </span>{' '}
          </>
        )}
        {remaining > 0 && (
          <span className="count-pill" aria-hidden="true">
            {t('lists.count', { count: remaining })}
          </span>
        )}
        <span className="visually-hidden">
          {remaining === 0
            ? t('lists.noItemsLeft')
            : t('lists.remaining', { count: remaining })}
        </span>
      </Link>
      {move && (
        <FlyoutMenu
          menu={menu}
          triggerClassName="icon-button"
          label={t('lists.move.button', { name: list.name })}
          trigger={<span aria-hidden="true">⋯</span>}
        >
          <button
            type="button"
            role="menuitem"
            className="flyout__item"
            disabled={!move.canMoveUp}
            onClick={() => void step('up')}
          >
            {t('lists.move.up')}
          </button>
          <button
            type="button"
            role="menuitem"
            className="flyout__item"
            disabled={!move.canMoveDown}
            onClick={() => void step('down')}
          >
            {t('lists.move.down')}
          </button>
        </FlyoutMenu>
      )}
    </li>
  );
}
