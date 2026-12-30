import { useEffect, useRef, useState } from 'react';
import * as trashIcon from '@fortawesome/free-solid-svg-icons/faTrashCan';
import { useTranslation } from 'react-i18next';
import { useSaveFailure } from '../hooks/useSaveFailure';
import { NotSavedAlert } from './NotSavedAlert';

interface Props {
  /** How many crossed-off items would be cleared; the button is hidden at zero. */
  count: number;
  headingId: string;
  title: string;
  onConfirm: () => Promise<unknown>;
}

/** The crossed-off section heading with a trash button that clears the section after a confirmation step. */
export function ClearCrossedOff({ count, headingId, title, onConfirm }: Props) {
  const { t } = useTranslation();
  const [confirming, setConfirming] = useState(false);
  const triggerRef = useRef<HTMLButtonElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const confirmRef = useRef<HTMLButtonElement>(null);
  const restoreFocus = useRef(false);
  const save = useSaveFailure<'clear'>();
  const open = confirming && count > 0;

  useEffect(() => {
    if (open) {
      confirmRef.current?.focus();
    } else if (restoreFocus.current) {
      restoreFocus.current = false;
      (triggerRef.current ?? headingRef.current)?.focus();
    }
  }, [open]);

  const close = () => {
    save.reset();
    restoreFocus.current = true;
    setConfirming(false);
  };

  return (
    <>
      <div className="section-title-bar">
        <h2 id={headingId} ref={headingRef} tabIndex={-1}>
          {title}
        </h2>
        {count > 0 && !open && (
          <button
            ref={triggerRef}
            type="button"
            className="icon-button"
            aria-label={t('items.clear.button')}
            title={t('items.clear.button')}
            onClick={() => setConfirming(true)}
          >
            <svg
              viewBox={`0 0 ${trashIcon.width} ${trashIcon.height}`}
              width="20"
              height="20"
              fill="currentColor"
              aria-hidden="true"
            >
              <path d={trashIcon.svgPathData} />
            </svg>
          </button>
        )}
      </div>
      {open && (
        <div
          role="group"
          aria-label={t('items.clear.group')}
          className="clear-confirm"
          onKeyDown={(event) => {
            if (event.key !== 'Escape') return;
            event.preventDefault();
            event.stopPropagation();
            close();
          }}
        >
          <p>{t('items.clear.confirm', { count })}</p>
          {save.failed && <NotSavedAlert />}
          <div className="list-row__actions">
            <button
              ref={confirmRef}
              type="button"
              className="button"
              onClick={async () => {
                if (await save.attempt('clear', onConfirm)) close();
              }}
            >
              {t('items.clear.confirmButton')}
            </button>
            <button
              type="button"
              className="button button--secondary"
              onClick={close}
            >
              {t('items.cancel')}
            </button>
          </div>
        </div>
      )}
    </>
  );
}
