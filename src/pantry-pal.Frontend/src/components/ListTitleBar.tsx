import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import type { FormEvent, KeyboardEvent, RefObject } from 'react';
import * as backIcon from '@fortawesome/free-solid-svg-icons/faChevronLeft';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { LIST_COLORS, displayName } from '@pantry-pal/shared';
import type { ListColor, ShoppingList } from '@pantry-pal/shared';
import { useDismissiblePopup } from '../hooks/useDismissiblePopup';
import {
  LIST_NAME_MAX,
  tintClasses,
  validateListName,
} from '../services/listsView';

interface ListActions {
  readonly list: ShoppingList;
  readonly allLists: readonly ShoppingList[];
  readonly itemCount: number;
  readonly onRename: (name: string) => Promise<unknown>;
  readonly onDelete: () => Promise<unknown>;
  readonly onSetFavorite: (favorite: boolean) => Promise<unknown>;
  readonly onSetColor: (color: ListColor | null) => Promise<unknown>;
}

const MENU_ITEMS = '[role="menuitem"],[role="menuitemradio"]';

interface Props {
  name?: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
  actions?: ListActions;
  /** False when the lists stay visible beside the list, so there is nothing to go back to. */
  showBack?: boolean;
}

function useReducedMotion() {
  const [reduced, setReduced] = useState(
    () =>
      window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false,
  );

  useEffect(() => {
    const query = window.matchMedia?.('(prefers-reduced-motion: reduce)');
    if (!query) return;
    const update = () => setReduced(query.matches);
    update();
    query.addEventListener('change', update);
    return () => query.removeEventListener('change', update);
  }, []);

  return reduced;
}

export function ListTitleBar({
  name,
  headingRef,
  actions,
  showBack = true,
}: Props) {
  const { t } = useTranslation();
  const id = useId();
  const menuId = useId();
  const inputId = useId();
  const errorId = useId();
  const colorLabelId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const cancelDeleteRef = useRef<HTMLButtonElement>(null);
  const [mode, setMode] = useState<'view' | 'rename' | 'confirm'>('view');
  const [draft, setDraft] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [overflow, setOverflow] = useState(false);
  const [animating, setAnimating] = useState(false);
  const [replay, setReplay] = useState(0);
  const [status, setStatus] = useState('');
  const [updateFailed, setUpdateFailed] = useState(false);
  const reducedMotion = useReducedMotion();
  const popup = useDismissiblePopup(true);
  const menu = useDismissiblePopup();

  useEffect(() => {
    if (!actions) setMode('view');
  }, [actions]);

  useEffect(() => {
    if (mode === 'rename') {
      inputRef.current?.focus();
      inputRef.current?.select();
    } else if (mode === 'confirm') {
      cancelDeleteRef.current?.focus();
    }
  }, [mode]);

  const closeEditor = () => {
    setError(null);
    setMode('view');
    requestAnimationFrame(() => menu.triggerRef.current?.focus());
  };

  const saveRename = async (event: FormEvent) => {
    event.preventDefault();
    if (!actions || busy) return;
    const problem = validateListName(draft, actions.allLists, actions.list.id);
    if (problem) {
      setError(t(`lists.errors.${problem}`, { max: LIST_NAME_MAX }));
      return;
    }
    setBusy(true);
    setError(null);
    try {
      await actions.onRename(displayName(draft));
      closeEditor();
    } catch {
      setError(t('lists.errors.saveFailed'));
    } finally {
      setBusy(false);
    }
  };

  const confirmDelete = async () => {
    if (!actions || busy) return;
    setBusy(true);
    setError(null);
    try {
      await actions.onDelete();
    } catch {
      setError(t('lists.errors.deleteFailed'));
      setBusy(false);
    }
  };

  // Closes the menu with focus back on its button, then announces the saved change.
  const applyChoice = async (
    apply: () => Promise<unknown>,
    announcement: string,
  ) => {
    menu.close(true);
    setStatus('');
    setUpdateFailed(false);
    try {
      await apply();
      setStatus(announcement);
    } catch {
      setUpdateFailed(true);
    }
  };

  const onMenuKeyDown = (event: KeyboardEvent<HTMLDivElement>) => {
    menu.onKeyDown(event);
    if (
      !menu.open ||
      !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(event.key)
    )
      return;
    const buttons = Array.from(
      menu.panelRef.current?.querySelectorAll<HTMLButtonElement>(MENU_ITEMS) ??
        [],
    );
    if (buttons.length === 0) return;
    event.preventDefault();
    const current = buttons.findIndex(
      (button) => button === document.activeElement,
    );
    const next =
      event.key === 'Home'
        ? 0
        : event.key === 'End'
          ? buttons.length - 1
          : (current + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) %
            buttons.length;
    buttons[next]?.focus();
  };

  useLayoutEffect(() => {
    const heading = headingRef.current;
    if (!heading || !name) {
      setOverflow(false);
      return;
    }
    const measure = () => {
      const replaySpace = popup.triggerRef.current
        ? popup.triggerRef.current.offsetWidth + 8
        : 0;
      setOverflow(heading.scrollWidth > heading.clientWidth + replaySpace);
    };
    measure();
    const observer =
      typeof ResizeObserver === 'undefined'
        ? null
        : new ResizeObserver(measure);
    observer?.observe(heading);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [headingRef, mode, name, overflow, popup.triggerRef]);

  useEffect(() => {
    const heading = headingRef.current;
    if (!heading || !overflow || reducedMotion) {
      setAnimating(false);
      if (heading) heading.scrollLeft = 0;
      return;
    }
    let frame = 0;
    const start = performance.now();
    heading.scrollLeft = 0;
    setAnimating(true);
    const step = (time: number) => {
      const progress = Math.min((time - start) / 3500, 1);
      heading.scrollLeft =
        (heading.scrollWidth - heading.clientWidth) * progress;
      if (progress < 1) {
        frame = requestAnimationFrame(step);
      } else {
        heading.scrollLeft = 0;
        setAnimating(false);
      }
    };
    frame = requestAnimationFrame(step);
    return () => {
      cancelAnimationFrame(frame);
      heading.scrollLeft = 0;
    };
  }, [headingRef, mode, name, overflow, reducedMotion, replay]);

  useEffect(() => {
    if (!overflow || !reducedMotion || mode === 'rename') popup.close(false);
  }, [mode, overflow, reducedMotion, popup.close]);

  const favorite = actions?.list.favorite === true;
  const tint = tintClasses(actions?.list.color);

  return (
    <div
      className={tint ? `items-title-bar ${tint}` : 'items-title-bar'}
      onBlur={popup.onBlur}
      onKeyDown={popup.onKeyDown}
    >
      {showBack && (
        <Link
          to="/lists"
          className="items-title-bar__back"
          aria-label={t('items.back')}
          tabIndex={0}
        >
          <svg
            viewBox={`0 0 ${backIcon.width} ${backIcon.height}`}
            width="15"
            height="24"
            fill="currentColor"
            data-icon={backIcon.iconName}
            aria-hidden="true"
          >
            <path d={backIcon.svgPathData} />
          </svg>
        </Link>
      )}
      {name && mode !== 'rename' && favorite && (
        <>
          <span className="items-title-bar__star" aria-hidden="true">
            ★
          </span>
          <span className="visually-hidden">{t('lists.favorite.state')}</span>
        </>

      )}
      {name && mode !== 'rename' && (
        <h1
          ref={headingRef}
          tabIndex={-1}
          className={`items-title-bar__name${animating ? ' items-title-bar__name--animating' : ''}`}
        >
          {name}
        </h1>
      )}
      {name && actions && mode === 'rename' && (
        <form
          className="list-row__edit items-title-bar__edit"
          onSubmit={(event) => void saveRename(event)}
          noValidate
        >
          <label htmlFor={inputId} className="visually-hidden">
            {t('lists.rename.label', { name })}
          </label>
          <input
            ref={inputRef}
            id={inputId}
            value={draft}
            aria-invalid={error !== null}
            aria-describedby={error ? errorId : undefined}
            onChange={(event) => setDraft(event.target.value)}
          />
          {error && (
            <p id={errorId} role="alert" className="error-text">
              {error}
            </p>
          )}
          <div className="list-row__actions">
            <button type="submit" className="button" disabled={busy}>
              {t('lists.rename.save')}
            </button>
            <button
              type="button"
              className="button button--secondary"
              disabled={busy}
              onClick={closeEditor}
            >
              {t('lists.cancel')}
            </button>
          </div>
        </form>
      )}
      {name && mode !== 'rename' && overflow && (
        <button
          ref={popup.triggerRef}
          type="button"
          className="icon-button"
          aria-label={t(reducedMotion ? 'items.showName' : 'items.replayName', {
            name,
          })}
          aria-expanded={reducedMotion ? popup.open : undefined}
          aria-controls={reducedMotion && popup.open ? id : undefined}
          onPointerDown={popup.onTriggerPointerDown}
          onClick={() => {
            if (!reducedMotion) setReplay((value) => value + 1);
            else if (popup.open) popup.close(true);
            else popup.setOpen(true);
          }}
        >
          <span aria-hidden="true">{reducedMotion ? '…' : '↻'}</span>
        </button>
      )}
      {name && overflow && reducedMotion && popup.open && (
        <div
          id={id}
          ref={popup.panelRef}
          role="dialog"
          aria-label={t('items.fullName')}
          className="popup items-title-bar__dialog"
        >
          <p>{name}</p>
          <button
            ref={popup.closeRef}
            type="button"
            className="button button--secondary"
            onClick={() => popup.close(true)}
          >
            {t('items.close')}
          </button>
        </div>
      )}
      {name && actions && mode !== 'rename' && (
        <div
          className="items-title-bar__menu"
          onBlur={menu.onBlur}
          onKeyDown={onMenuKeyDown}
        >
          <button
            ref={menu.triggerRef}
            type="button"
            className="icon-button"
            aria-label={t('lists.menu.button', { name })}
            aria-haspopup="menu"
            aria-expanded={menu.open}
            disabled={mode === 'confirm'}
            aria-controls={menu.open ? menuId : undefined}
            onPointerDown={menu.onTriggerPointerDown}
            onClick={() => (menu.open ? menu.close(true) : menu.setOpen(true))}
          >
            <span aria-hidden="true">⋯</span>
          </button>
          {menu.open && (
            <div
              id={menuId}
              ref={menu.panelRef}
              role="menu"
              className="popup items-title-bar__menu-panel"
              onPointerDown={(event) => {
                // Keep WebKit from blurring and dismissing the menu before click.
                if (event.button === 0) event.preventDefault();
              }}
            >
              <button
                ref={menu.closeRef}
                type="button"
                role="menuitem"
                className="button button--secondary"
                onClick={() => {
                  menu.close(false);
                  setError(null);
                  setDraft(name);
                  setMode('rename');
                }}
              >
                {t('lists.rename.short')}
              </button>
              <button
                type="button"
                role="menuitem"
                className="button button--secondary"
                onClick={() => {
                  menu.close(false);
                  setError(null);
                  setMode('confirm');
                }}
              >
                {t('lists.delete.short')}
              </button>
              <button
                type="button"
                role="menuitem"
                className="button button--secondary"
                onClick={() =>
                  void applyChoice(
                    () => actions.onSetFavorite(!favorite),
                    t(
                      favorite
                        ? 'lists.favorite.removed'
                        : 'lists.favorite.added',
                    ),
                  )
                }
              >
                {t(favorite ? 'lists.favorite.remove' : 'lists.favorite.add')}
              </button>
              <div
                role="group"
                aria-labelledby={colorLabelId}
                className="items-title-bar__menu-group"
              >
                <span id={colorLabelId} className="items-title-bar__menu-label">
                  {t('lists.color.group')}
                </span>
                {[...LIST_COLORS, null].map((color) => {
                  const checked = (actions.list.color ?? null) === color;
                  const colorName = t(`lists.color.${color ?? 'none'}`);
                  return (
                    <button
                      key={color ?? 'none'}
                      type="button"
                      role="menuitemradio"
                      aria-checked={checked}
                      className="button button--secondary menu-option"
                      onClick={() =>
                        void applyChoice(
                          () => actions.onSetColor(color),
                          color
                            ? t('lists.color.set', { color: colorName })
                            : t('lists.color.removed'),
                        )
                      }
                    >
                      <span
                        className={`menu-option__swatch${color ? ` tint tint--${color}` : ''}`}
                        aria-hidden="true"
                      />
                      <span className="menu-option__check" aria-hidden="true">
                        {checked ? '✓' : ''}
                      </span>
                      {colorName}
                    </button>
                  );
                })}
              </div>
            </div>
          )}
        </div>
      )}
      {name && actions && mode !== 'rename' && (
        <p role="status" className="visually-hidden">
          {status}
        </p>
      )}
      {name && actions && updateFailed && (
        <p role="alert" className="error-text popup items-title-bar__dialog">
          {t('lists.errors.updateFailed')}
        </p>
      )}
      {name && actions && mode === 'confirm' && (
        <div
          role="group"
          aria-label={t('lists.delete.group', { name })}
          className="popup items-title-bar__dialog"
          onKeyDown={(event) => {
            if (event.key === 'Escape' && !busy) {
              event.preventDefault();
              event.stopPropagation();
              closeEditor();
            }
          }}
        >
          <p>{t('lists.delete.confirm', { name, count: actions.itemCount })}</p>
          {error && (
            <p role="alert" className="error-text">
              {error}
            </p>
          )}
          <div className="list-row__actions">
            <button
              type="button"
              className="button"
              disabled={busy}
              onClick={() => void confirmDelete()}
            >
              {t('lists.delete.confirmButton')}
            </button>
            <button
              ref={cancelDeleteRef}
              type="button"
              className="button button--secondary"
              disabled={busy}
              onClick={closeEditor}
            >
              {t('lists.cancel')}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
