import { memo, useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { ListField } from '@pantry-pal/shared';
import type { ListReviewView } from '../hooks/useListRecovery';
import { useSaveFailure } from '../hooks/useSaveFailure';
import { NotSavedAlert } from './NotSavedAlert';
import { isListColor } from '../services/listsView';
import type { ListFieldValue } from '../services/outbox.types';

interface Props {
  readonly entries: readonly ListReviewView[];
  /** "Keep current" of a conflict, or "Discard" of a rejected edit. */
  readonly onDismiss: (key: string) => Promise<unknown>;
  /** "Use my value" of a conflict, or "Retry" of a rejected edit. */
  readonly onResubmit: (key: string) => Promise<unknown>;
}

function blockedMessageKey(view: ListReviewView): string {
  if (view.reason && view.reason !== 'rejected') {
    return `lists.recovery.blocked.${view.reason}`;
  }
  if (view.status === 400) return 'lists.recovery.blocked.rejectedInvalid';
  if (view.status === 403) return 'lists.recovery.blocked.rejectedForbidden';
  if (view.status === 409 && view.field === 'name') {
    return 'lists.recovery.blocked.rejectedNameTaken';
  }
  return 'lists.recovery.blocked.rejected';
}

function detailField(path: string): ListField | null {
  const field = path.replace(/^changes\./, '');
  return field === 'name' || field === 'favorite' || field === 'color'
    ? field
    : null;
}

/** Conflicts and rejected edits of lists, each with explicit, keyboard-operable ways to resolve it. */
export const ListRecovery = memo(function ListRecovery({
  entries,
  onDismiss,
  onResubmit,
}: Props) {
  const { t } = useTranslation();
  const headingId = useId();
  const save = useSaveFailure<string>();
  if (entries.length === 0) return null;

  const fallbackName = t('lists.recovery.unnamedList');
  const label = (field: ListField) => t(`lists.recovery.field.${field}`);
  const show = (field: ListField, value: ListFieldValue | undefined) => {
    if (field === 'favorite') {
      return t(
        value === true
          ? 'lists.recovery.favoriteYes'
          : 'lists.recovery.favoriteNo',
      );
    }
    if (field === 'color') {
      return isListColor(value)
        ? t(`lists.color.${value}`)
        : t('lists.color.none');
    }
    return String(value ?? '');
  };

  return (
    <section className="recovery" aria-labelledby={headingId}>
      <h2 id={headingId}>{t('lists.recovery.heading')}</h2>
      <p role="status" className="muted">
        {t('lists.recovery.summary', { count: entries.length })}
      </p>
      <ul className="list-rows">
        {entries.map((view) => {
          const name = view.listName ?? fallbackName;
          const field = t(`lists.recovery.fieldInline.${view.field}`);
          const detailsId = `${headingId}-details-${view.key}`;
          const describedBy = view.details.length > 0 ? detailsId : undefined;
          const conflict = view.kind === 'conflict';
          return (
            <li key={view.key} className="list-row recovery__entry">
              <p className="recovery__message">
                {conflict
                  ? t('lists.recovery.conflict.message', { name, field })
                  : t(blockedMessageKey(view), {
                      name,
                      field,
                      status: view.status,
                    })}
              </p>
              {view.details.length > 0 && (
                <ul
                  id={detailsId}
                  className="recovery__problems"
                  aria-label={t('lists.recovery.blocked.problems', { name })}
                >
                  {view.details.map((detail) => {
                    const problemField = detailField(detail.path);
                    return (
                      <li key={`${detail.path}:${detail.message}`}>
                        {problemField
                          ? t('lists.recovery.blocked.problem', {
                              field: label(problemField),
                              message: detail.message,
                            })
                          : detail.message}
                      </li>
                    );
                  })}
                </ul>
              )}
              <dl className="recovery__details">
                <div>
                  <dt>{label(view.field)}</dt>
                  {conflict && (
                    <dd>
                      {t('lists.recovery.serverValue', {
                        value: show(view.field, view.serverValue),
                      })}
                    </dd>
                  )}
                  <dd>
                    {t('lists.recovery.yourValue', {
                      value: show(view.field, view.attemptedValue),
                    })}
                  </dd>
                </div>
              </dl>
              <div className="list-row__actions">
                <button
                  type="button"
                  className="button button--secondary"
                  aria-label={t(
                    conflict
                      ? 'lists.recovery.conflict.keepLabel'
                      : 'lists.recovery.blocked.discardLabel',
                    { name, field },
                  )}
                  aria-describedby={describedBy}
                  onClick={() =>
                    void save.attempt(view.key, () => onDismiss(view.key))
                  }
                >
                  {t(
                    conflict
                      ? 'lists.recovery.conflict.keep'
                      : 'lists.recovery.blocked.discard',
                  )}
                </button>
                <button
                  type="button"
                  className="button"
                  aria-label={t(
                    conflict
                      ? 'lists.recovery.conflict.useMineLabel'
                      : 'lists.recovery.blocked.retryLabel',
                    { name, field },
                  )}
                  aria-describedby={describedBy}
                  onClick={() =>
                    void save.attempt(view.key, () => onResubmit(view.key))
                  }
                >
                  {t(
                    conflict
                      ? 'lists.recovery.conflict.useMine'
                      : 'lists.recovery.blocked.retry',
                  )}
                </button>
              </div>
              {save.failed === view.key && <NotSavedAlert />}
            </li>
          );
        })}
      </ul>
    </section>
  );
});

ListRecovery.displayName = 'ListRecovery';
