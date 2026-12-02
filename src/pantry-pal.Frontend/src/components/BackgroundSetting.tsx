import { useEffect, useId, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useAppearance } from '../hooks/useAppearance';
import { useAppearanceWrites } from '../hooks/useAppearanceWrites';
import { useBackground } from '../hooks/useBackground';
import { BACKGROUND_MODES } from '../services/appearance.types';
import { MAX_UPLOAD_BYTES } from '../services/appearanceService';
import { ChoiceOption } from './ChoiceOption';

const BYTES_PER_MEGABYTE = 1_048_576;
const MAX_IMAGE_SIDE = 8192;
const MAX_IMAGE_MEGAPIXELS = 32;
const IMAGE_TYPES = 'image/jpeg,image/png,image/webp';

interface BackgroundSettingProps {
  readonly userId: string | undefined;
}

/** The household's shared background: Plain, Seasonal or an uploaded image. Changes need a connection and are never queued. */
export function BackgroundSetting({ userId }: BackgroundSettingProps) {
  const { t } = useTranslation();
  const appearanceState = useAppearance(userId);
  const writes = useAppearanceWrites(appearanceState);
  const { display, retry } = useBackground(userId, appearanceState);
  const name = useId();
  const descriptionId = useId();
  const uploadId = useId();
  const uploadHintId = useId();
  const needsImageId = useId();
  const restoreFocus = useRef<HTMLElement | null>(null);
  const { appearance, access, loading, loadFailed } = appearanceState;

  useEffect(() => {
    if (writes.busy !== null) return;
    const target = restoreFocus.current;
    if (target?.isConnected && !target.matches(':disabled')) {
      target.focus();
      restoreFocus.current = null;
    }
  }, [writes.busy]);

  if (access === 'forbidden' || display.kind === 'forbidden') {
    return (
      <p role="alert" className="error-text">
        {t('settings.appearance.background.accessDenied')}
      </p>
    );
  }
  if (access === 'unauthorized') return null;

  const imageId = appearance?.background.imageId ?? null;
  const locked = loading || !appearance;
  const statusKey = writes.busy
    ? writes.busy
    : loading
      ? 'loading'
      : writes.pendingConfirmation
        ? 'pending'
        : display.kind === 'unavailable'
          ? 'unavailable'
          : display.kind === 'suppressed'
            ? 'suppressed'
            : null;

  return (
    <div className="setting">
      <fieldset className="setting-group" aria-describedby={descriptionId}>
        <legend>{t('settings.appearance.background.legend')}</legend>
        <p id={descriptionId} className="muted setting__description">
          {t('settings.appearance.background.description')}
        </p>
        {BACKGROUND_MODES.map((mode) => (
          <ChoiceOption
            key={mode}
            name={name}
            value={mode}
            checked={appearance?.background.mode === mode}
            disabled={locked || (mode === 'uploaded' && imageId === null)}
            describedBy={
              mode === 'uploaded' && imageId === null ? needsImageId : undefined
            }
            onSelect={() => {
              restoreFocus.current =
                document.activeElement instanceof HTMLElement
                  ? document.activeElement
                  : null;
              writes.selectMode(mode);
            }}
          >
            {t(`settings.appearance.background.modes.${mode}`)}
          </ChoiceOption>
        ))}
        {imageId === null && (
          <p id={needsImageId} className="muted setting__description">
            {t('settings.appearance.background.needsImage')}
          </p>
        )}
      </fieldset>

      <div className="field">
        <label htmlFor={uploadId} className="setting__label">
          {imageId === null
            ? t('settings.appearance.background.upload')
            : t('settings.appearance.background.replace')}
        </label>
        <input
          id={uploadId}
          type="file"
          className="setting__file"
          accept={IMAGE_TYPES}
          disabled={locked || writes.busy !== null}
          aria-describedby={uploadHintId}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            // Clearing the field lets the same file be chosen again.
            event.currentTarget.value = '';
            if (file) {
              restoreFocus.current = event.currentTarget;
              writes.upload(file);
            }
          }}
        />
        <p id={uploadHintId} className="muted setting__description">
          {t('settings.appearance.background.uploadHint', {
            megabytes: MAX_UPLOAD_BYTES / BYTES_PER_MEGABYTE,
            side: MAX_IMAGE_SIDE,
            megapixels: MAX_IMAGE_MEGAPIXELS,
          })}
        </p>
      </div>

      <p role="status" className="muted setting__status">
        {statusKey && t(`settings.appearance.background.status.${statusKey}`)}
      </p>
      {loadFailed && (
        <p role="alert" className="error-text">
          {t('settings.appearance.background.loadError')}
        </p>
      )}
      {writes.problem && (
        <p role="alert" className="error-text">
          {t(`settings.appearance.background.problem.${writes.problem}`)}
        </p>
      )}
      <div className="setting__actions">
        {writes.pendingConfirmation && (
          <button
            type="button"
            className="button button--secondary"
            disabled={writes.busy !== null}
            onClick={writes.confirm}
          >
            {t('settings.appearance.background.confirm')}
          </button>
        )}
        {(loadFailed || display.kind === 'unavailable') && (
          <button
            type="button"
            className="button button--secondary"
            onClick={retry}
          >
            {t('settings.appearance.background.retry')}
          </button>
        )}
      </div>
    </div>
  );
}
