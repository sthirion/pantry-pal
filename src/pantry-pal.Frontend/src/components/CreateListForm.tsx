import { useId, useRef, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { displayName } from '@pantry-pal/shared';
import type { ShoppingList } from '@pantry-pal/shared';
import { LIST_NAME_MAX, validateListName } from '../services/listsView';

interface Props {
  readonly lists: readonly ShoppingList[];
  readonly onCreate: (name: string) => Promise<unknown>;
}

/** The always-visible row that adds a list, laid out like the row that adds an item. */
export function CreateListForm({ lists, onCreate }: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState('');
  const [busy, setBusy] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const errorId = useId();

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setAnnouncement('');
    const problem = validateListName(name, lists);
    if (problem) {
      setError(t(`lists.errors.${problem}`, { max: LIST_NAME_MAX }));
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setBusy(true);
    const created = displayName(name);
    try {
      await onCreate(created);
      setName('');
      setAnnouncement(t('lists.create.created', { name: created }));
    } catch {
      setError(t('lists.errors.saveFailed'));
    } finally {
      setBusy(false);
      inputRef.current?.focus();
    }
  };

  return (
    <form className="list-form list-form--item" onSubmit={onSubmit} noValidate>
      <div className="field">
        <label htmlFor={inputId} className="visually-hidden">
          {t('lists.create.label')}
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          placeholder={t('lists.create.label')}
          autoComplete="off"
          enterKeyHint="done"
          value={name}
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          onChange={(e) => setName(e.target.value)}
        />
        <div aria-live="polite" aria-atomic="true" className="visually-hidden">
          {announcement}
        </div>
        {error && (
          <p id={errorId} role="alert" className="error-text">
            {error}
          </p>
        )}
      </div>
      <button
        type="submit"
        className="button"
        aria-label={t('lists.create.submit')}
        disabled={busy}
      >
        +
      </button>
    </form>
  );
}
