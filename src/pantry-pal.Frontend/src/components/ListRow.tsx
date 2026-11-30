import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ShoppingList } from '@pantry-pal/shared';
import { tintClasses } from '../services/listsView';

interface Props {
  readonly list: ShoppingList;
  readonly remaining: number;
}

export function ListRow({ list, remaining }: Props) {
  const { t } = useTranslation();
  const tint = tintClasses(list.color);
  return (
    <li
      className={`${tint ? `list-row ${tint}` : 'list-row'} list-row--list`}
    >
      <Link to={`/lists/${list.id}`} className="list-row__link" tabIndex={0}>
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
    </li>
  );
}
