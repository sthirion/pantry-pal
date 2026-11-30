import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ShoppingList } from '@pantry-pal/shared';

interface Props {
  readonly list: ShoppingList;
  readonly remaining: number;
  readonly selected?: boolean;
}

export function ListRow({ list, remaining, selected = false }: Props) {
  const { t } = useTranslation();
  return (
    <li
      className={`list-row list-row--list${selected ? ' list-row--selected' : ''}`}
    >
      <Link
        to={`/lists/${list.id}`}
        className="list-row__link"
        aria-current={selected ? 'page' : undefined}
        tabIndex={0}
      >
        <span className="list-row__name">{list.name}</span>{' '}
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
    </li>
  );
}
