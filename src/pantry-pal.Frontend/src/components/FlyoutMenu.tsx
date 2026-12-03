import { useEffect, useId, useLayoutEffect, useState } from 'react';
import type { KeyboardEvent, ReactNode } from 'react';
import type { DismissiblePopup } from '../hooks/useDismissiblePopup';

const MENU_ITEMS =
  '[role="menuitem"]:not(:disabled),[role="menuitemradio"]:not(:disabled)';
/** Space kept between a flyout and the bottom of the viewport before it opens upward instead. */
const VIEWPORT_MARGIN_PX = 8;

interface Props {
  /** The popup state; the owner keeps it so it can close the menu and refocus its trigger. */
  readonly menu: DismissiblePopup;
  readonly trigger: ReactNode;
  readonly triggerClassName: string;
  /** The trigger's accessible name when its content is only a symbol. */
  readonly label?: string;
  readonly title?: string;
  readonly disabled?: boolean;
  /** Keeps the trigger focusable but stops it from opening, as for a locked row. */
  readonly inert?: boolean;
  readonly describedBy?: string;
  readonly className?: string;
  readonly panelClassName?: string;
  readonly children: ReactNode;
}

function menuItems(panel: HTMLElement | null) {
  return Array.from(panel?.querySelectorAll<HTMLElement>(MENU_ITEMS) ?? []);
}

/** A menu button with a panel of `role="menuitem"` entries that flies out below it, or above it near the bottom. */
export function FlyoutMenu({
  menu,
  trigger,
  triggerClassName,
  label,
  title,
  disabled = false,
  inert = false,
  describedBy,
  className,
  panelClassName,
  children,
}: Props) {
  const id = useId();
  const [upward, setUpward] = useState(false);
  const { open, panelRef, triggerRef } = menu;

  useLayoutEffect(() => {
    const panel = panelRef.current;
    const anchor = triggerRef.current;
    if (!open || !panel || !anchor) {
      setUpward(false);
      return;
    }
    const below =
      window.innerHeight -
      anchor.getBoundingClientRect().bottom -
      VIEWPORT_MARGIN_PX;
    // Above the trigger there is room only down to the top of the scroll area, which the header covers.
    const top = Math.max(
      anchor.closest('.app-scroll, .split-pane')?.getBoundingClientRect().top ??
        0,
      0,
    );
    const above = anchor.getBoundingClientRect().top - top - VIEWPORT_MARGIN_PX;
    panel.style.removeProperty('--flyout-max-height');
    const goUp = panel.offsetHeight > below && above > below;
    // The header floats above the page, so a panel taller than the room it opens into scrolls inside itself.
    panel.style.setProperty(
      '--flyout-max-height',
      `${Math.max(goUp ? above : below, 0)}px`,
    );
    setUpward(goUp);
  }, [open, panelRef, triggerRef]);

  useEffect(() => {
    if (open) menuItems(panelRef.current)[0]?.focus({ preventScroll: true });
  }, [open, panelRef]);

  const onKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    menu.onKeyDown(event);
    if (!open || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key))
      return;
    const items = menuItems(panelRef.current);
    if (items.length === 0) return;
    event.preventDefault();
    const current = items.findIndex((item) => item === document.activeElement);
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? items.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + items.length) %
            items.length;
    items[next]?.focus();
  };

  return (
    <div
      className={className ? `flyout ${className}` : 'flyout'}
      onBlur={menu.onBlur}
      onKeyDown={onKeyDown}
    >
      <button
        ref={triggerRef}
        type="button"
        className={triggerClassName}
        aria-label={label}
        title={title}
        aria-haspopup="menu"
        aria-expanded={open}
        aria-controls={open ? id : undefined}
        aria-disabled={inert || undefined}
        aria-describedby={describedBy}
        disabled={disabled}
        onPointerDown={menu.onTriggerPointerDown}
        onClick={() => {
          if (open) menu.close(true);
          else if (!inert) menu.setOpen(true);
        }}
      >
        {trigger}
      </button>
      {open && (
        <div
          id={id}
          ref={panelRef}
          role="menu"
          className={[
            'flyout__panel',
            upward ? 'flyout__panel--up' : '',
            panelClassName ?? '',
          ]
            .filter(Boolean)
            .join(' ')}
          onPointerDown={(event) => {
            // Keeps WebKit from blurring and dismissing the menu before the click lands.
            if (event.button === 0) event.preventDefault();
          }}
        >
          {children}
        </div>
      )}
    </div>
  );
}

/** A labelled section of a flyout menu. */
export function FlyoutGroup({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  const id = useId();
  return (
    <div role="group" aria-labelledby={id} className="flyout__group">
      <span id={id} className="flyout__label">
        {label}
      </span>
      {children}
    </div>
  );
}
