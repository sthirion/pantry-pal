import { useId, useState } from 'react';
import type { FormEvent, RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { displayName } from '@pantry-pal/shared';
import type { ShoppingList } from '@pantry-pal/shared';
import { LIST_NAME_MAX, validateListName } from '../services/listsView';

interface Props {
  lists: readonly ShoppingList[];
  onCreate: (name: string) => Promise<unknown>;
  inputRef: RefObject<HTMLInputElement | null>;
  onCreated?: () => void;
  onCancel?: () => void;
}

export function CreateListForm({
  lists,
  onCreate,
  inputRef,
  onCreated,
  onCancel,
}: Props) {
  const { t } = useTranslation();
  const [name, setName] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const inputId = useId();
  const errorId = useId();

  const onSubmit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    const problem = validateListName(name, lists);
    if (problem) {
      setError(t(`lists.errors.${problem}`, { max: LIST_NAME_MAX }));
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await onCreate(displayName(name));
      setName('');
      onCreated?.();
    } catch {
      setError(t('lists.errors.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className="list-form" onSubmit={onSubmit} noValidate>
      <div className="field">
        <label htmlFor={inputId}>{t('lists.create.label')}</label>
        <input
          ref={inputRef}
          id={inputId}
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
      </div>
      <div className="list-form__actions">
        <button type="submit" className="button" disabled={busy}>
          {t('lists.create.submit')}
        </button>
        {onCancel && (
          <button
            type="button"
            className="button button--secondary"
            disabled={busy}
            onClick={onCancel}
          >
            {t('lists.cancel')}
          </button>
        )}
      </div>
    </form>
  );
}
