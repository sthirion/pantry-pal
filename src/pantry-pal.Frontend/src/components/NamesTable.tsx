import { memo } from 'react';
import { useTranslation } from 'react-i18next';
import type { ManagedName } from '../services/manageNames';

interface RowProps {
  readonly entry: ManagedName;
  readonly formatDate: (isoTimestamp: string) => string | null;
}

const NameRow = memo(function NameRow({ entry, formatDate }: RowProps) {
  const { t } = useTranslation();
  const date = formatDate(entry.lastUsedAt);
  return (
    <tr>
      <th scope="row" className="names-table__name">
        {entry.name}
      </th>
      <td className="names-table__count">
        {t('manage.table.count', { count: entry.useCount })}
      </td>
      <td>
        {date === null ? (
          t('manage.table.dateUnavailable')
        ) : (
          <time dateTime={entry.lastUsedAt}>{date}</time>
        )}
      </td>
    </tr>
  );
});
NameRow.displayName = 'NameRow';

interface Props {
  readonly names: readonly ManagedName[];
  readonly formatDate: (isoTimestamp: string) => string | null;
}

/** Read-only table of item names with how often and when each was last used. */
export function NamesTable({ names, formatDate }: Props) {
  const { t } = useTranslation();
  return (
    <table className="names-table">
      <caption className="visually-hidden">{t('manage.table.caption')}</caption>
      <thead>
        <tr>
          <th scope="col">{t('manage.table.name')}</th>
          <th scope="col" className="names-table__count">
            {t('manage.table.countHeader')}
          </th>
          <th scope="col">{t('manage.table.lastUsed')}</th>
        </tr>
      </thead>
      <tbody>
        {names.map((entry) => (
          <NameRow key={entry.identity} entry={entry} formatDate={formatDate} />
        ))}
      </tbody>
    </table>
  );
}
