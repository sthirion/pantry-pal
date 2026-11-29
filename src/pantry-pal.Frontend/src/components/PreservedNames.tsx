import { useId, useState } from 'react';
import type { FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { displayName } from '@pantry-pal/shared';
import { usePreservedNames } from '../hooks/usePreservedNames';
import type { PreservedName } from '../services/db';
import {
  cancelPreservation,
  dismissNotAdded,
  retryBlockedCreate,
  retryPreservedName,
} from '../services/preservedNames';

function BlockedCreate({
  seq,
  name,
}: {
  readonly seq: number;
  readonly name: string;
}) {
  const { t } = useTranslation();
  const [error, setError] = useState(false);
  const retry = async () => {
    setError(false);
    try {
      await retryBlockedCreate(seq);
    } catch {
      setError(true);
    }
  };
  return (
    <li className="list-row recovery__entry">
      <p>{t('preservation.createAccess', { name })}</p>
      {error && <p role="alert">{t('preservation.actionError')}</p>}
      <button type="button" className="button" onClick={() => void retry()}>
        {t('preservation.retryCreate')}
      </button>
    </li>
  );
}

function PreservedNameEntry({ entry }: { readonly entry: PreservedName }) {
  const { t } = useTranslation();
  const inputId = useId();
  const errorId = useId();
  const [name, setName] = useState(entry.name);
  const [confirming, setConfirming] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const perform = async (action: () => Promise<void>) => {
    setError(null);
    try {
      await action();
    } catch {
      setError(t('preservation.actionError'));
    }
  };

  const retry = (event: FormEvent) => {
    event.preventDefault();
    const normalized = displayName(name);
    if (normalized.length === 0 || normalized.length > 200) {
      setError(t('preservation.invalidName'));
      return;
    }
    void perform(() => retryPreservedName(entry.id, normalized));
  };

  return (
    <li className="list-row recovery__entry">
      {entry.source === 'item-not-added' && !entry.noticeDismissed && (
        <p role="status">
          {t(`preservation.notAdded.${entry.state}`, { name: entry.name })}
        </p>
      )}
      {entry.state === 'pending' && (
        <p>{t('preservation.pending', { name: entry.name })}</p>
      )}
      {entry.state === 'review' && (
        <>
          <p>
            {t(
              entry.errorStatus === 403
                ? 'preservation.access'
                : 'preservation.review',
              { name: entry.name, status: entry.errorStatus },
            )}
          </p>
          <form className="list-row__edit" onSubmit={retry} noValidate>
            <label htmlFor={inputId}>{t('preservation.name')}</label>
            <input
              id={inputId}
              value={name}
              aria-invalid={error !== null}
              aria-describedby={error ? errorId : undefined}
              onChange={(event) => setName(event.target.value)}
            />
            <button type="submit" className="button">
              {t('preservation.retry')}
            </button>
          </form>
        </>
      )}
      {error && (
        <p id={errorId} role="alert" className="error-text">
          {error}
        </p>
      )}
      {(entry.state === 'pending' || entry.state === 'review') &&
        !confirming && (
          <button
            type="button"
            className="button button--secondary"
            onClick={() => setConfirming(true)}
          >
            {t('preservation.cancel')}
          </button>
        )}
      {confirming && (
        <div
          role="group"
          aria-label={t('preservation.cancelLabel', { name: entry.name })}
        >
          <p>{t('preservation.cancelWarning')}</p>
          <button
            type="button"
            className="button"
            onClick={() => void perform(() => cancelPreservation(entry.id))}
          >
            {t('preservation.confirmCancel')}
          </button>
          <button
            type="button"
            className="button button--secondary"
            onClick={() => setConfirming(false)}
          >
            {t('preservation.keepTrying')}
          </button>
        </div>
      )}
      {entry.source === 'item-not-added' && !entry.noticeDismissed && (
        <button
          type="button"
          className="button button--secondary"
          onClick={() => void perform(() => dismissNotAdded(entry.id))}
        >
          {t('preservation.dismiss')}
        </button>
      )}
    </li>
  );
}

export function PreservedNames() {
  const { t } = useTranslation();
  const { entries, blockedCreates, error } = usePreservedNames();
  if (error) return <p role="alert">{t('preservation.loadError')}</p>;
  if (entries.length === 0 && blockedCreates.length === 0) return null;
  return (
    <section className="recovery" aria-label={t('preservation.heading')}>
      <h2>{t('preservation.heading')}</h2>
      <ul className="list-rows">
        {entries.map((entry) => (
          <PreservedNameEntry key={entry.id} entry={entry} />
        ))}
        {blockedCreates.map(({ seq, name }) => (
          <BlockedCreate key={seq} seq={seq} name={name} />
        ))}
      </ul>
    </section>
  );
}
