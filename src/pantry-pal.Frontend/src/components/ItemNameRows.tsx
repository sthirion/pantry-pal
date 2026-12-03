import { memo } from 'react';
import * as trashIcon from '@fortawesome/free-solid-svg-icons/faTrashCan';
import { useTranslation } from 'react-i18next';
import type { ManagedName } from '../services/manageNames';

interface RowProps {
  readonly entry: ManagedName;
  /** True when deleting is not possible right now (offline, or this name's delete is in flight). */
  readonly unavailable: boolean;
  readonly onDelete: (name: string) => void;
}

const NameRow = memo(function NameRow({
  entry,
  unavailable,
  onDelete,
}: RowProps) {
  const { t } = useTranslation();
  const label = t('manage.delete.button', { name: entry.name });
  return (
    <li className="list-row name-row">
      <span className="name-row__name">{entry.name}</span>
      <button
        type="button"
        className="icon-button"
        data-name-key={entry.identity}
        aria-label={label}
        title={label}
        aria-disabled={unavailable}
        onClick={() => {
          if (!unavailable) onDelete(entry.name);
        }}
      >
        <svg
          viewBox={`0 0 ${trashIcon.width} ${trashIcon.height}`}
          width="20"
          height="20"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d={trashIcon.svgPathData} />
        </svg>
      </button>
    </li>
  );
});
NameRow.displayName = 'NameRow';

interface Props {
  readonly names: readonly ManagedName[];
  readonly offline: boolean;
  readonly busy: ReadonlySet<string>;
  readonly onDelete: (name: string) => void;
}

/** The item names as rows, each with a delete button. */
export function ItemNameRows({ names, offline, busy, onDelete }: Props) {
  const { t } = useTranslation();
  return (
    <ul className="list-rows" aria-label={t('manage.listLabel')}>
      {names.map((entry) => (
        <NameRow
          key={entry.identity}
          entry={entry}
          unavailable={offline || busy.has(entry.name)}
          onDelete={onDelete}
        />
      ))}
    </ul>
  );
}
