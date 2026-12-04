import { memo, useEffect, useRef, useState } from 'react';
import * as trashIcon from '@fortawesome/free-solid-svg-icons/faTrashCan';
import { useTranslation } from 'react-i18next';
import type { ManagedName } from '../services/manageNames';
import { NameEditForm } from './NameEditForm';

interface RowProps {
  readonly entry: ManagedName;
  /** True when deleting is not possible right now (offline, or this name's delete is in flight). */
  readonly unavailable: boolean;
  readonly onDelete: (name: string) => void;
  readonly offline: boolean;
  readonly onRename: (name: string, typed: string) => Promise<string | null>;
}

const NameRow = memo(function NameRow({
  entry,
  unavailable,
  onDelete,
  offline,
  onRename,
}: RowProps) {
  const { t } = useTranslation();
  const [editing, setEditing] = useState(false);
  const nameRef = useRef<HTMLButtonElement>(null);
  const returnFocus = useRef(false);
  const label = t('manage.delete.button', { name: entry.name });
  const renameLabel = t('manage.rename.button', { name: entry.name });

  useEffect(() => {
    if (!editing && returnFocus.current) {
      returnFocus.current = false;
      nameRef.current?.focus();
    }
  }, [editing]);

  if (editing) {
    return (
      <li className="list-row">
        <NameEditForm
          name={entry.name}
          unavailable={offline}
          onSave={onRename}
          onClose={() => {
            returnFocus.current = true;
            setEditing(false);
          }}
        />
      </li>
    );
  }

  return (
    <li className="list-row name-row">
      <button
        type="button"
        ref={nameRef}
        className="name-row__name"
        data-rename-key={entry.identity}
        aria-label={renameLabel}
        title={renameLabel}
        aria-disabled={unavailable}
        onClick={() => {
          if (!unavailable) setEditing(true);
        }}
      >
        {entry.name}
      </button>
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
  readonly onRename: (name: string, typed: string) => Promise<string | null>;
}

/** The item names as rows: pressing a name edits it, and each row has a delete button. */
export function ItemNameRows({
  names,
  offline,
  busy,
  onDelete,
  onRename,
}: Props) {
  const { t } = useTranslation();
  return (
    <ul className="list-rows" aria-label={t('manage.listLabel')}>
      {names.map((entry) => (
        <NameRow
          key={entry.identity}
          entry={entry}
          unavailable={offline || busy.has(entry.name)}
          onDelete={onDelete}
          offline={offline}
          onRename={onRename}
        />
      ))}
    </ul>
  );
}
