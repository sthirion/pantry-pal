import { memo, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useSaveFailure } from '../hooks/useSaveFailure';
import type { TransferView } from '../hooks/useTransfers';
import { NotSavedAlert } from './NotSavedAlert';

interface Props {
  readonly transfers: readonly TransferView[];
  readonly onDiscard: (seq: number) => Promise<unknown>;
  /** Resolves to false when the item or the destination list is no longer there. */
  readonly onRetry: (seq: number) => Promise<boolean>;
  readonly onKeepEdits: (seq: number) => Promise<unknown>;
  readonly onRevertEffect: (seq: number) => Promise<unknown>;
}

function messageKey(view: TransferView): string {
  const reason = view.blocked?.reason;
  if (reason === 'transfer_conflict') return 'conflict';
  if (reason === 'transfer_id_reused') return 'idReused';
  const status = view.blocked?.status;
  if (status === 400) return 'invalid';
  if (status === 403) return 'forbidden';
  if (status === 404) return 'notFound';
  return 'rejected';
}

/** Copies and moves the server did not accept: nothing was applied, and the member decides to try again or cancel. */
export const TransferRecovery = memo(function TransferRecovery({
  transfers,
  onDiscard,
  onRetry,
  onKeepEdits,
  onRevertEffect,
}: Props) {
  const { t } = useTranslation();
  const headingId = useId();
  const [unavailable, setUnavailable] = useState<ReadonlySet<number>>(
    new Set(),
  );
  const save = useSaveFailure<number>();
  if (transfers.length === 0) return null;

  const retry = async (seq: number) => {
    const queued = await onRetry(seq);
    setUnavailable((current) => {
      const next = new Set(current);
      if (queued) next.delete(seq);
      else next.add(seq);
      return next;
    });
  };

  return (
    <section className="recovery" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('items.transfer.review.heading')}</h2>
      <p role="status" className="muted">
        {t('items.transfer.review.summary', { count: transfers.length })}
      </p>
      <ul className="list-rows">
        {transfers.map((view) => {
          const name = view.sourceName ?? t('items.recovery.unnamedItem');
          const list = view.destinationName ?? t('items.transfer.unnamedList');
          const verb = t(`items.transfer.verb.${view.action}`);
          const edited = view.blocked?.recoveryRequired === true;
          return (
            <li key={view.seq} className="list-row recovery__entry">
              <p role="alert" className="recovery__message error-text">
                {t(
                  edited
                    ? 'items.transfer.review.edited'
                    : `items.transfer.review.${messageKey(view)}`,
                  {
                    name,
                    list,
                    verb,
                    status: view.blocked?.status,
                  },
                )}
              </p>
              {edited && (
                <p className="muted">
                  {t('items.transfer.review.editedDetails', { name, list })}
                </p>
              )}
              {!edited && unavailable.has(view.seq) && (
                <p role="alert" className="error-text">
                  {t('items.transfer.review.unavailable', { name })}
                </p>
              )}
              <div className="list-row__actions">
                {edited ? (
                  <>
                    <button
                      type="button"
                      className="button button--secondary"
                      aria-label={t('items.transfer.review.keepLabel', {
                        name,
                      })}
                      onClick={() =>
                        void save.attempt(view.seq, () => onKeepEdits(view.seq))
                      }
                    >
                      {t('items.transfer.review.keep')}
                    </button>
                    <button
                      type="button"
                      className="button"
                      aria-label={t('items.transfer.review.revertLabel', {
                        name,
                      })}
                      onClick={() =>
                        void save.attempt(view.seq, () =>
                          onRevertEffect(view.seq),
                        )
                      }
                    >
                      {t('items.transfer.review.revert')}
                    </button>
                  </>
                ) : (
                  <>
                    <button
                      type="button"
                      className="button button--secondary"
                      aria-label={t('items.transfer.review.cancelLabel', {
                        verb,
                        name,
                        list,
                      })}
                      onClick={() =>
                        void save.attempt(view.seq, () => onDiscard(view.seq))
                      }
                    >
                      {t('items.transfer.review.cancel')}
                    </button>
                    <button
                      type="button"
                      className="button"
                      aria-label={t('items.transfer.review.retryLabel', {
                        verb,
                        name,
                        list,
                      })}
                      onClick={() =>
                        void save.attempt(view.seq, () => retry(view.seq))
                      }
                    >
                      {t('items.transfer.review.retry')}
                    </button>
                  </>
                )}
              </div>
              {save.failed === view.seq && <NotSavedAlert />}
            </li>
          );
        })}
      </ul>
    </section>
  );
});

TransferRecovery.displayName = 'TransferRecovery';
