import { useCallback, useEffect, useRef, useState } from 'react';
import type { RefObject } from 'react';

function focusItemToggle(itemId: string) {
  for (const el of document.querySelectorAll<HTMLElement>('[data-item-id]')) {
    if (el.dataset.itemId === itemId) {
      el.focus();
      return true;
    }
  }
  return false;
}

/**
 * Notices when the item being renamed disappears from the list (another member
 * deleted it): reports it once and moves focus to the next displayed item's
 * toggle button, else the previous one's, else the list heading. A deletion the
 * member makes from the menu never counts, because the editor is closed by then.
 * The notice clears when the next rename starts or `dismiss` is called.
 *
 * @param orderedIds item ids in displayed order (active, then crossed off)
 * @param ready true once the list is loaded and shown
 */
export function useDeletedWhileEditing(
  orderedIds: readonly string[],
  ready: boolean,
  headingRef: RefObject<HTMLElement | null>,
) {
  const [deleted, setDeleted] = useState(false);
  const editingIds = useRef(new Set<string>());
  const previousIds = useRef<readonly string[]>([]);

  const onEditingChange = useCallback((itemId: string, editing: boolean) => {
    if (editing) {
      setDeleted(false);
      editingIds.current.add(itemId);
    } else {
      editingIds.current.delete(itemId);
    }
  }, []);
  const dismiss = useCallback(() => setDeleted(false), []);

  useEffect(() => {
    const previous = previousIds.current;
    previousIds.current = orderedIds;
    if (!ready) {
      editingIds.current.clear();
      return;
    }
    const gone = [...editingIds.current].filter(
      (editingId) => !orderedIds.includes(editingId),
    );
    gone.forEach((editingId) => editingIds.current.delete(editingId));
    const id = gone.find((editingId) => previous.includes(editingId));
    if (id === undefined) return;

    setDeleted(true);
    const at = previous.indexOf(id);
    const kept = (candidate: string) => orderedIds.includes(candidate);
    const neighbour =
      previous.slice(at + 1).find(kept) ??
      previous.slice(0, at).reverse().find(kept);
    if (neighbour === undefined || !focusItemToggle(neighbour)) {
      headingRef.current?.focus();
    }
  }, [orderedIds, ready, headingRef]);

  return { deleted, onEditingChange, dismiss };
}
