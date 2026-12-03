import { useCallback, useEffect, useRef, useState } from 'react';
import type { FocusEvent, KeyboardEvent, PointerEvent } from 'react';

export type DismissiblePopup = ReturnType<typeof useDismissiblePopup>;

export function useDismissiblePopup(closeOnScroll = false) {
  const [open, setOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLDivElement>(null);

  const close = useCallback((returnFocus: boolean) => {
    setOpen(false);
    if (returnFocus) triggerRef.current?.focus({ preventScroll: true });
  }, []);

  useEffect(() => {
    if (!open) return;
    closeRef.current?.focus({ preventScroll: true });
    if (!closeOnScroll) return;
    const positions = new Map<EventTarget, [number, number]>();
    let ancestor = triggerRef.current?.parentElement;
    while (ancestor) {
      positions.set(ancestor, [ancestor.scrollLeft, ancestor.scrollTop]);
      ancestor = ancestor.parentElement;
    }
    positions.set(window, [window.scrollX, window.scrollY]);
    positions.set(document, [window.scrollX, window.scrollY]);
    const onScroll = (event: Event) => {
      if (!event.target) return;
      const previous = positions.get(event.target);
      if (!previous) return;
      const current =
        event.target instanceof HTMLElement
          ? [event.target.scrollLeft, event.target.scrollTop]
          : [window.scrollX, window.scrollY];
      if (current[0] !== previous[0] || current[1] !== previous[1])
        close(false);
    };
    window.addEventListener('scroll', onScroll, true);
    return () => window.removeEventListener('scroll', onScroll, true);
  }, [open, close, closeOnScroll]);

  const onBlur = (event: FocusEvent<HTMLElement>) => {
    if (
      event.relatedTarget instanceof Node &&
      (triggerRef.current?.contains(event.relatedTarget) ||
        panelRef.current?.contains(event.relatedTarget))
    ) {
      return;
    }
    close(false);
  };

  const onTriggerPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (open && event.button === 0) event.preventDefault();
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (open && event.key === 'Escape') {
      event.preventDefault();
      event.stopPropagation();
      close(true);
    }
  };

  return {
    open,
    setOpen,
    triggerRef,
    closeRef,
    panelRef,
    close,
    onBlur,
    onKeyDown,
    onTriggerPointerDown,
  };
}
