import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';

interface Props {
  readonly name: string;
  /** True when saving is not possible right now (offline). */
  readonly unavailable: boolean;
  /** Resolves to the error to show, or `null` when the editor can close. */
  readonly onSave: (name: string, typed: string) => Promise<string | null>;
  readonly onClose: () => void;
}

/** The inline editor of one saved item name. */
export function NameEditForm({ name, unavailable, onSave, onClose }: Props) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState(name);
  const [error, setError] = useState<string | null>(null);
  const [saving, setSaving] = useState(false);
  const inputId = useId();
  const errorId = useId();
  const inputRef = useRef<HTMLInputElement>(null);

  useEffect(() => {
    inputRef.current?.focus();
    inputRef.current?.select();
  }, []);

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (saving || unavailable) return;
    setSaving(true);
    setError(null);
    const problem = await onSave(name, draft);
    setSaving(false);
    if (problem === null) onClose();
    else setError(problem);
  };

  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    if (!saving) onClose();
  };

  return (
    <form
      className="list-row__edit"
      onSubmit={(event) => void submit(event)}
      onKeyDown={cancelOnEscape}
      noValidate
    >
      <label htmlFor={inputId} className="visually-hidden">
        {t('manage.rename.label', { name })}
      </label>
      <input
        id={inputId}
        ref={inputRef}
        type="text"
        autoComplete="off"
        enterKeyHint="done"
        value={draft}
        readOnly={saving}
        aria-invalid={error !== null}
        aria-describedby={error ? errorId : undefined}
        onChange={(event) => setDraft(event.target.value)}
      />
      {error && (
        <p id={errorId} role="alert" className="error-text">
          {error}
        </p>
      )}
      <div className="list-row__actions">
        <button
          type="submit"
          className="button"
          aria-disabled={saving || unavailable}
        >
          {t('manage.rename.save')}
        </button>
        <button
          type="button"
          className="button button--secondary"
          disabled={saving}
          onClick={onClose}
        >
          {t('manage.rename.cancel')}
        </button>
      </div>
    </form>
  );
}
