import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import type { ItemTransferAction, ListItem } from '@pantry-pal/shared';
import type { DestinationList } from '../hooks/useTransfers';
import {
  findDestinationMatch,
  previewOutcome,
  TransferUnavailableError,
} from '../services/transfers';

interface Props {
  item: ListItem;
  action: ItemTransferAction;
  destinations: readonly DestinationList[];
  status: 'loading' | 'ready' | 'error';
  onRetry: () => void;
  onConfirm: (destinationListId: string) => Promise<unknown>;
  onCancel: () => void;
}

/** Picks the list to copy or move an item to and says what the destination will see, before anything is queued. */
export function TransferChooser({
  item,
  action,
  destinations,
  status,
  onRetry,
  onConfirm,
  onCancel,
}: Props) {
  const { t } = useTranslation();
  const [destinationId, setDestinationId] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const selectId = useId();
  const previewId = useId();
  const errorId = useId();
  const selectRef = useRef<HTMLSelectElement>(null);

  useEffect(() => {
    selectRef.current?.focus();
  }, []);

  const destination = destinations.find((list) => list.id === destinationId);
  const outcome = destination
    ? previewOutcome(findDestinationMatch(item, destination.items))
    : null;

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (!destination || busy) return;
    setError(null);
    setBusy(true);
    try {
      await onConfirm(destination.id);
    } catch (failure) {
      setBusy(false);
      setError(
        t(
          failure instanceof TransferUnavailableError
            ? `items.transfer.errors.${failure.reason}`
            : 'items.transfer.errors.failed',
          { name: item.name },
        ),
      );
    }
  };

  const cancelOnEscape = (event: KeyboardEvent) => {
    if (event.key !== 'Escape') return;
    event.preventDefault();
    onCancel();
  };

  return (
    <form
      className="list-row__edit transfer-chooser"
      onSubmit={submit}
      onKeyDown={cancelOnEscape}
      noValidate
    >
      <fieldset className="transfer-chooser__fieldset">
        <legend>
          {t(`items.transfer.${action}.legend`, { name: item.name })}
        </legend>
        {status === 'loading' ? (
          <p role="status" aria-busy="true">
            {t('items.transfer.loading')}
          </p>
        ) : status === 'error' ? (
          <div>
            <p role="alert" className="error-text">
              {t('items.transfer.loadError')}
            </p>
            <button
              type="button"
              className="button button--secondary"
              onClick={onRetry}
            >
              {t('items.transfer.retryLoad')}
            </button>
          </div>
        ) : destinations.length === 0 ? (
          <p role="status">{t('items.transfer.noLists')}</p>
        ) : (
          <>
            <label htmlFor={selectId}>{t('items.transfer.destination')}</label>
            <select
              id={selectId}
              ref={selectRef}
              value={destinationId}
              aria-describedby={
                [outcome && previewId, error && errorId]
                  .filter(Boolean)
                  .join(' ') || undefined
              }
              onChange={(event) => {
                setDestinationId(event.target.value);
                setError(null);
              }}
            >
              <option value="">{t('items.transfer.choose')}</option>
              {destinations.map((list) => (
                <option key={list.id} value={list.id}>
                  {list.name}
                </option>
              ))}
            </select>
            <p id={previewId} role="status" className="muted">
              {destination &&
                outcome &&
                `${t(`items.transfer.preview.${outcome}`, {
                  name: item.name,
                  list: destination.name,
                })}${
                  action === 'move'
                    ? ` ${t('items.transfer.preview.removeSource')}`
                    : ''
                }`}
            </p>
          </>
        )}
        {error && (
          <p id={errorId} role="alert" className="error-text">
            {error}
          </p>
        )}
        <div className="list-row__actions">
          {status === 'ready' && destinations.length > 0 && (
            <button
              type="submit"
              className="button"
              disabled={!destination || busy}
            >
              {t(`items.transfer.${action}.submit`)}
            </button>
          )}
          <button
            type="button"
            className="button button--secondary"
            onClick={onCancel}
          >
            {t('items.cancel')}
          </button>
        </div>
      </fieldset>
    </form>
  );
}
