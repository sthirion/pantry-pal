import { useEffect, useRef, useState } from 'react';
import type { DragEvent } from 'react';

/** A touch has to rest on a row's name this long before a drag starts. */
export const HOLD_MS = 500;
/** Moving more than this many CSS px from the touch start before the hold completes cancels the drag. */
export const HOLD_TOLERANCE_PX = 10;
/** The click a browser synthesizes after a touch ends arrives well within this time. */
const CLICK_SUPPRESS_MS = 500;
const DRAG_TYPE = 'application/x-pantry-pal-row';
const DROP_ATTRIBUTE = 'data-drop-target';

export type RowKind = 'list' | 'item';

interface Options {
  readonly id: string;
  readonly kind: RowKind;
  readonly favorite: boolean;
  readonly enabled: boolean;
  /** Called once when `sourceId` is dropped on this row or, for touch, on `targetId`. */
  readonly onDrop: (sourceId: string, targetId: string) => void;
}

/**
 * Drag and drop for one row. A mouse drags the row itself (native drag and drop); a touch drags after holding
 * the row's name (`handleRef`) for `HOLD_MS`. Rows only accept rows of the same kind and favourite group, so a
 * drop never crosses the favourite boundary. Nothing here writes: a cancelled drag calls nothing.
 */
export function useRowDrag<Handle extends HTMLElement>({
  id,
  kind,
  favorite,
  enabled,
  onDrop,
}: Options) {
  const group = favorite ? 'favorite' : 'other';
  const type = `${DRAG_TYPE}-${kind}-${group}`;
  const handleRef = useRef<Handle>(null);
  const touching = useRef(false);
  const onDropRef = useRef(onDrop);
  const [dragging, setDragging] = useState(false);
  const [over, setOver] = useState(false);

  useEffect(() => {
    onDropRef.current = onDrop;
  });

  useEffect(() => {
    const handle = handleRef.current;
    if (!enabled || !handle) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let suppressTimer: ReturnType<typeof setTimeout> | undefined;
    let origin: { x: number; y: number } | null = null;
    let active = false;
    let suppressClick = false;
    let target: HTMLElement | null = null;

    const mark = (next: HTMLElement | null) => {
      if (next === target) return;
      target?.removeAttribute(DROP_ATTRIBUTE);
      next?.setAttribute(DROP_ATTRIBUTE, 'true');
      target = next;
    };
    const rowAt = (x: number, y: number) => {
      const row = document
        .elementFromPoint?.(x, y)
        ?.closest<HTMLElement>('[data-row-id]');
      return row &&
        row.dataset.rowId !== id &&
        row.dataset.rowKind === kind &&
        row.dataset.rowGroup === group
        ? row
        : null;
    };
    const reset = () => {
      clearTimeout(timer);
      origin = null;
      touching.current = false;
      mark(null);
      if (active) {
        active = false;
        setDragging(false);
      }
    };

    const onTouchStart = (event: TouchEvent) => {
      reset();
      const touch = event.touches[0];
      if (event.touches.length !== 1 || !touch) return;
      clearTimeout(suppressTimer);
      suppressClick = false;
      touching.current = true;
      origin = { x: touch.clientX, y: touch.clientY };
      timer = setTimeout(() => {
        active = true;
        setDragging(true);
      }, HOLD_MS);
    };
    const onTouchMove = (event: TouchEvent) => {
      const touch = event.touches[0];
      if (!touch || !origin) return;
      if (active) {
        event.preventDefault();
        mark(rowAt(touch.clientX, touch.clientY));
      } else if (
        Math.hypot(touch.clientX - origin.x, touch.clientY - origin.y) >
        HOLD_TOLERANCE_PX
      ) {
        reset();
      }
    };
    const onTouchEnd = (event: TouchEvent) => {
      if (active) {
        // Stops the click the browser would synthesize; the click guard below covers the browsers that still send it.
        event.preventDefault();
        const touch = event.changedTouches[0];
        const row = touch ? rowAt(touch.clientX, touch.clientY) : null;
        suppressClick = true;
        suppressTimer = setTimeout(() => {
          suppressClick = false;
        }, CLICK_SUPPRESS_MS);
        if (row?.dataset.rowId) onDropRef.current(id, row.dataset.rowId);
      }
      reset();
    };
    const onClick = (event: MouseEvent) => {
      if (!suppressClick) return;
      suppressClick = false;
      event.preventDefault();
      event.stopPropagation();
    };
    // A long press would otherwise open the browser's context menu or select text instead of dragging.
    const onContextMenu = (event: Event) => {
      if (origin) event.preventDefault();
    };

    // touchmove must be non-passive to stop the page from scrolling once the drag is active.
    handle.addEventListener('touchstart', onTouchStart, { passive: true });
    handle.addEventListener('touchmove', onTouchMove, { passive: false });
    handle.addEventListener('touchend', onTouchEnd);
    handle.addEventListener('touchcancel', reset);
    handle.addEventListener('click', onClick, true);
    handle.addEventListener('contextmenu', onContextMenu);
    return () => {
      handle.removeEventListener('touchstart', onTouchStart);
      handle.removeEventListener('touchmove', onTouchMove);
      handle.removeEventListener('touchend', onTouchEnd);
      handle.removeEventListener('touchcancel', reset);
      handle.removeEventListener('click', onClick, true);
      handle.removeEventListener('contextmenu', onContextMenu);
      clearTimeout(suppressTimer);
      reset();
    };
  }, [enabled, id, kind, group]);

  const accepts = (event: DragEvent) =>
    enabled && Array.from(event.dataTransfer.types).includes(type);

  const rowProps = {
    draggable: enabled ? true : undefined,
    'data-row-id': id,
    'data-row-kind': kind,
    'data-row-group': group,
    'data-drop-target': over ? 'true' : undefined,
    onDragStart: (event: DragEvent) => {
      // A touch hold is ours; the browser's own long-press drag would fight it.
      if (!enabled || touching.current) {
        event.preventDefault();
        return;
      }
      event.dataTransfer.setData(type, id);
      event.dataTransfer.effectAllowed = 'move';
      // Drag the ghost of the whole row, whichever part of it (a link or a button) the pointer grabbed.
      if (typeof event.dataTransfer.setDragImage === 'function') {
        const rect = event.currentTarget.getBoundingClientRect();
        event.dataTransfer.setDragImage(
          event.currentTarget,
          event.clientX - rect.left,
          event.clientY - rect.top,
        );
      }
      setDragging(true);
    },
    onDragEnd: () => setDragging(false),
    onDragOver: (event: DragEvent) => {
      if (!accepts(event)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'move';
      setOver(true);
    },
    onDragLeave: (event: DragEvent) => {
      if (
        !(event.relatedTarget instanceof Node) ||
        !event.currentTarget.contains(event.relatedTarget)
      ) {
        setOver(false);
      }
    },
    onDrop: (event: DragEvent) => {
      if (!accepts(event)) return;
      event.preventDefault();
      setOver(false);
      const sourceId = event.dataTransfer.getData(type);
      if (sourceId && sourceId !== id) onDrop(sourceId, id);
    },
  };

  return { rowProps, handleRef, dragging };
}
