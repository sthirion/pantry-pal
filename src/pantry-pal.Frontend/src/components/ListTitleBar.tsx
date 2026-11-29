import { useEffect, useId, useLayoutEffect, useState } from 'react';
import type { RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { useDismissiblePopup } from '../hooks/useDismissiblePopup';

interface Props {
  name?: string;
  headingRef: RefObject<HTMLHeadingElement | null>;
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

export function ListTitleBar({ name, headingRef }: Props) {
  const { t } = useTranslation();
  const id = useId();
  const [overflow, setOverflow] = useState(false);
  const [animating, setAnimating] = useState(false);
  const [replay, setReplay] = useState(0);
  const reducedMotion = useReducedMotion();
  const popup = useDismissiblePopup(true);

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
  }, [headingRef, name, overflow, popup.triggerRef]);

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
  }, [headingRef, name, overflow, reducedMotion, replay]);

  useEffect(() => {
    if (!overflow || !reducedMotion) popup.close(false);
  }, [overflow, reducedMotion, popup.close]);

  return (
    <div
      className="items-title-bar"
      onBlur={popup.onBlur}
      onKeyDown={popup.onKeyDown}
    >
      <Link
        to="/lists"
        className="items-title-bar__back"
        aria-label={t('items.back')}
        tabIndex={0}
      >
        <span aria-hidden="true">←</span>
      </Link>
      {name && (
        <h1
          ref={headingRef}
          tabIndex={-1}
          className={`items-title-bar__name${animating ? ' items-title-bar__name--animating' : ''}`}
        >
          {name}
        </h1>
      )}
      {name && overflow && (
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
    </div>
  );
}
