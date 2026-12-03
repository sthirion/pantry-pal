import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { NameDialogState } from '../hooks/useNameDeletion';

interface Props {
  readonly state: NameDialogState;
  readonly onConfirm: () => void;
  readonly onClose: () => void;
  /** Called when a list link is followed: close without returning focus to the page that is being left. */
  readonly onNavigate: () => void;
}

/** A modal that asks before deleting an item name, or explains which lists keep it from being deleted. */
export function NameDeleteDialog({
  state,
  onConfirm,
  onClose,
  onNavigate,
}: Props) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const initialFocusRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const blocked = state.kind === 'blocked';

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // Browsers without <dialog> modal support still show it, just not modally.
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    initialFocusRef.current?.focus();
    return () => {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
    };
  }, []);

  return (
    <dialog
      ref={dialogRef}
      className="name-dialog"
      aria-labelledby={titleId}
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
    >
      <h2 id={titleId}>
        {blocked
          ? t('manage.delete.blockedTitle', { name: state.name })
          : t('manage.delete.confirmTitle', { name: state.name })}
      </h2>
      {state.kind === 'blocked' ? (
        <>
          <p>{t('manage.delete.blockedBody')}</p>
          <ul className="name-dialog__lists">
            {state.lists.map((list) => (
              <li key={list.id}>
                <Link
                  to={`/lists/${encodeURIComponent(list.id)}`}
                  state={{ highlightName: state.name }}
                  onClick={onNavigate}
                >
                  {list.name}
                </Link>
              </li>
            ))}
          </ul>
        </>
      ) : (
        <p>{t('manage.delete.confirmBody')}</p>
      )}
      <div className="list-form__actions">
        {state.kind === 'blocked' ? (
          <button
            ref={initialFocusRef}
            type="button"
            className="button"
            onClick={onClose}
          >
            {t('manage.delete.close')}
          </button>
        ) : (
          <>
            <button
              type="button"
              className="button button--danger"
              onClick={onConfirm}
            >
              {t('manage.delete.confirm')}
            </button>
            <button
              ref={initialFocusRef}
              type="button"
              className="button button--secondary"
              onClick={onClose}
            >
              {t('manage.delete.cancel')}
            </button>
          </>
        )}
      </div>
    </dialog>
  );
}
