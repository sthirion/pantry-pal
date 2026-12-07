import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { displayName, isNameChange, titleCaseName } from '@pantry-pal/shared';
import { ITEM_NAME_MAX, validateItemName } from '../services/itemsView';
import { renameSavedName } from '../services/nameRename';

export interface NameRename {
  /** Polite message for a rename that finished; empty until one does. */
  readonly announcement: string;
  /** Saves the typed name; resolves to the message to show in the editor, or `null` when it can close. */
  readonly rename: (name: string, typed: string) => Promise<string | null>;
}

/** Validates and saves one item name edit. */
export function useNameRename(
  onRenamed: (name: string, newName: string) => void,
): NameRename {
  const { t } = useTranslation();
  const [announcement, setAnnouncement] = useState('');

  const rename = useCallback(
    async (name: string, typed: string) => {
      const problem = validateItemName(typed);
      if (problem) return t(`items.errors.${problem}`, { max: ITEM_NAME_MAX });
      if (!isNameChange(name, displayName(typed))) return null;
      const newName = titleCaseName(typed);
      setAnnouncement('');
      try {
        const outcome = await renameSavedName(name, newName);
        if (outcome.kind === 'onList') {
          return t('manage.rename.onList', {
            name: newName,
            lists: outcome.lists.map((list) => list.name).join(', '),
          });
        }
        if (outcome.kind !== 'renamed') {
          return t(`manage.rename.${outcome.kind}`, { name });
        }
      } catch {
        return t('manage.rename.failed', { name });
      }
      setAnnouncement(t('manage.rename.done', { name, newName }));
      onRenamed(name, newName);
      return null;
    },
    [onRenamed, t],
  );

  return { announcement, rename };
}
