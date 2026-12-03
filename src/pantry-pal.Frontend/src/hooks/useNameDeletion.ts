import { useCallback, useState } from 'react';
import type { NameInUseList } from '@pantry-pal/shared';
import { useTranslation } from 'react-i18next';
import { deleteSavedName, findListsWithName } from '../services/nameDeletion';

/** The dialog the page shows for a delete: a confirmation, or the lists that block it. */
export type NameDialogState =
  | { readonly kind: 'confirm'; readonly name: string }
  | {
      readonly kind: 'blocked';
      readonly name: string;
      readonly lists: readonly NameInUseList[];
    };

export interface NameDeletion {
  readonly dialog: NameDialogState | null;
  /** Names with a delete in flight. */
  readonly busy: ReadonlySet<string>;
  /** Polite message for a delete that finished; empty until one does. */
  readonly announcement: string;
  /** Alert text for a delete that failed; `null` when there is none. */
  readonly failure: string | null;
  /** Checks this device for lists holding the name, then opens the matching dialog. */
  readonly request: (name: string) => Promise<void>;
  readonly confirm: () => Promise<void>;
  readonly close: () => void;
}

/** Deletes one saved item name at a time: local list check, confirmation, then the server call. */
export function useNameDeletion(
  onDeleted: (name: string) => void,
): NameDeletion {
  const { t } = useTranslation();
  const [dialog, setDialog] = useState<NameDialogState | null>(null);
  const [busy, setBusy] = useState<ReadonlySet<string>>(new Set());
  const [announcement, setAnnouncement] = useState('');
  const [failure, setFailure] = useState<string | null>(null);

  const fail = useCallback(
    (name: string) => setFailure(t('manage.delete.failed', { name })),
    [t],
  );

  const request = useCallback(
    async (name: string) => {
      setFailure(null);
      try {
        const lists = await findListsWithName(name);
        setDialog(
          lists.length > 0
            ? { kind: 'blocked', name, lists }
            : { kind: 'confirm', name },
        );
      } catch {
        fail(name);
      }
    },
    [fail],
  );

  const confirm = useCallback(async () => {
    if (dialog?.kind !== 'confirm') return;
    const { name } = dialog;
    setDialog(null);
    setFailure(null);
    setBusy((current) => new Set(current).add(name));
    try {
      const outcome = await deleteSavedName(name);
      if (outcome.kind === 'inUse') {
        setDialog({ kind: 'blocked', name, lists: outcome.lists });
      } else {
        setAnnouncement(t('manage.delete.done', { name }));
        onDeleted(name);
      }
    } catch {
      fail(name);
    } finally {
      setBusy((current) => {
        const next = new Set(current);
        next.delete(name);
        return next;
      });
    }
  }, [dialog, fail, onDeleted, t]);

  const close = useCallback(() => setDialog(null), []);

  return { dialog, busy, announcement, failure, request, confirm, close };
}
