import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { nameKey } from '@pantry-pal/shared';
import { useSuggestionPool } from '../hooks/useSuggestionPool';
import { isValidScanName, MAX_SCAN_NAME_LENGTH } from '../services/scanOutcome';
import { matchSuggestions } from '../services/suggestions';

interface Props {
  readonly barcode: string;
  readonly onSave: (name: string) => void;
  readonly onCancel: () => void;
  /** Why the last save failed; the prompt stays open with the typed name so the user can retry or cancel. */
  readonly error?: string;
}

const FOCUSABLE =
  'input:not(:disabled), button:not(:disabled), a[href], [tabindex]:not([tabindex="-1"])';

/** A modal that asks what an unknown barcode stands for. It traps focus and hands it back to the opener on close. */
export function ScanNamePrompt({ barcode, onSave, onCancel, error }: Props) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const titleId = useId();
  const inputId = useId();
  const errorId = useId();
  const [text, setText] = useState('');
  const [invalid, setInvalid] = useState(false);
  const pool = useSuggestionPool();
  const suggestions = matchSuggestions(text, pool, []).filter(
    (suggestion) => nameKey(suggestion.name) !== nameKey(text),
  );

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    // Browsers without <dialog> modal support still show it, just not modally.
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    inputRef.current?.focus();
    return () => {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      if (opener?.isConnected && !opener.matches(':disabled')) opener.focus();
    };
  }, []);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!isValidScanName(text)) {
      setInvalid(true);
      inputRef.current?.focus();
      return;
    }
    onSave(text);
  };

  const keepFocusInside = (event: KeyboardEvent<HTMLDialogElement>) => {
    if (event.key !== 'Tab') return;
    const controls = Array.from(
      event.currentTarget.querySelectorAll<HTMLElement>(FOCUSABLE),
    );
    const first = controls[0];
    const last = controls[controls.length - 1];
    if (!first || !last) return;
    const active = document.activeElement;
    if (event.shiftKey && active === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && active === last) {
      event.preventDefault();
      first.focus();
    }
  };

  return (
    <dialog
      ref={dialogRef}
      className="name-dialog scan-prompt"
      aria-labelledby={titleId}
      data-testid="scan-name-prompt"
      onKeyDown={keepFocusInside}
      onCancel={(event) => {
        event.preventDefault();
        onCancel();
      }}
    >
      <h2 id={titleId}>{t('scanner.prompt.title')}</h2>
      <p className="muted">{t('scanner.prompt.barcode', { barcode })}</p>
      <form className="list-form" onSubmit={submit} noValidate>
        <div className="field">
          <label htmlFor={inputId} className="setting__label">
            {t('scanner.prompt.label')}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            type="text"
            autoComplete="off"
            value={text}
            aria-invalid={invalid}
            aria-describedby={invalid || error ? errorId : undefined}
            onChange={(event) => {
              setText(event.target.value);
              setInvalid(false);
            }}
          />
          {(invalid || error) && (
            <p id={errorId} role="alert" className="error-text">
              {invalid
                ? t('scanner.failure.invalidName', {
                    max: MAX_SCAN_NAME_LENGTH,
                  })
                : error}
            </p>
          )}
        </div>
        {suggestions.length > 0 && (
          <ul
            className="scan-prompt__suggestions"
            aria-label={t('scanner.prompt.suggestions')}
          >
            {suggestions.map((suggestion) => (
              <li key={nameKey(suggestion.name)}>
                <button
                  type="button"
                  className="button button--secondary"
                  onClick={() => {
                    setText(suggestion.name);
                    setInvalid(false);
                    inputRef.current?.focus();
                  }}
                >
                  {suggestion.name}
                </button>
              </li>
            ))}
          </ul>
        )}
        <div className="list-form__actions">
          <button type="submit" className="button">
            {t('scanner.prompt.save')}
          </button>
          <button
            type="button"
            className="button button--secondary"
            onClick={onCancel}
          >
            {t('scanner.prompt.cancel')}
          </button>
        </div>
      </form>
    </dialog>
  );
}
