import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { ShoppingList } from '@pantry-pal/shared';

interface Props {
  readonly list: ShoppingList;
  readonly remaining: number;
}

export function ListRow({ list, remaining }: Props) {
  const { t } = useTranslation();
  return (
    <li className="list-row">
      <Link to={`/lists/${list.id}`} className="list-row__link">
        <span className="list-row__name">{list.name}</span>
        <span className="muted">
          {t('lists.remaining', { count: remaining })}
        </span>
      </Link>
    </li>
  );
}
