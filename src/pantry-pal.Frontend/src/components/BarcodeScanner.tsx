import { useEffect, useId, useRef, useState } from 'react';
import type { FormEvent, ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { normalizeBarcode } from '@pantry-pal/shared';
import { useBarcodeScanner } from '../hooks/useBarcodeScanner';
import type { ScanMode, ScanResult } from '../services/barcodeDetection.types';

interface Props {
  /** `single` stops after one result; `continuous` stays open and reports each code in view once. */
  readonly mode: ScanMode;
  readonly onResult: (result: ScanResult) => void;
  readonly onClose: () => void;
  /** Shown inside the modal below the controls, so that the caller's messages stay visible while it is open. */
  readonly children?: ReactNode;
}

/**
 * A modal that reads a barcode number from the camera, a photo or typed digits. Mount it to open it and unmount it to
 * close it. In `single` mode the caller announces the result in a live region of its own.
 */
export function BarcodeScanner({ mode, onResult, onClose, children }: Props) {
  const { t } = useTranslation();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const titleId = useId();
  const photoId = useId();
  const scanner = useBarcodeScanner(mode, onResult);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener =
      document.activeElement instanceof HTMLElement
        ? document.activeElement
        : null;
    // Browsers without <dialog> modal support still show it, just not modally.
    if (typeof dialog.showModal === 'function') dialog.showModal();
    else dialog.setAttribute('open', '');
    closeRef.current?.focus();
    return () => {
      if (typeof dialog.close === 'function') dialog.close();
      else dialog.removeAttribute('open');
      if (opener?.isConnected && !opener.matches(':disabled')) opener.focus();
    };
  }, []);

  const progress = scanner.photoPreparing
    ? t('scanner.photo.preparing')
    : scanner.cameraStarting
      ? t('scanner.camera.starting')
      : '';

  return (
    <dialog
      ref={dialogRef}
      className="name-dialog scanner"
      aria-labelledby={titleId}
      data-testid="scanner-dialog"
      onCancel={(event) => {
        // A cancelled file chooser sends the same event from the photo input; only Escape closes the scanner.
        if (event.target !== event.currentTarget) return;
        event.preventDefault();
        onClose();
      }}
    >
      <div className="scanner__header">
        <h2 id={titleId}>{t('scanner.title')}</h2>
        <button
          ref={closeRef}
          type="button"
          className="button button--secondary"
          data-testid="scanner-close"
          onClick={onClose}
        >
          {t('scanner.close')}
        </button>
      </div>
      {scanner.cameraVisible && (
        <div className="scanner__view">
          <video
            ref={scanner.videoRef}
            data-testid="scanner-video"
            aria-hidden="true"
            autoPlay
            muted
            playsInline
          />
          <span className="scanner__target" />
        </div>
      )}
      <p role="status" className="muted scanner__progress">
        {progress}
      </p>
      {scanner.problem && (
        <p role="alert" className="error-text" data-testid="scanner-error">
          {t(`scanner.error.${scanner.problem}`)}
        </p>
      )}
      <div className="field">
        <label htmlFor={photoId} className="setting__label">
          {t('scanner.photo.label')}
        </label>
        <input
          id={photoId}
          type="file"
          accept="image/*"
          className="setting__file"
          data-testid="scanner-photo"
          disabled={scanner.decoderUnavailable}
          onChange={(event) => {
            const file = event.currentTarget.files?.[0];
            // Clearing the field lets the same file be chosen again.
            event.currentTarget.value = '';
            if (file) void scanner.decodePhoto(file);
          }}
        />
      </div>
      {scanner.photoUnreadable && (
        <p
          role="alert"
          className="error-text"
          data-testid="scanner-photo-error"
        >
          {t('scanner.error.unreadablePhoto')}
        </p>
      )}
      <ManualEntry onSubmit={scanner.reportManual} />
      {mode === 'continuous' && (
        <p role="status" data-testid="scanner-result">
          {scanner.announcement && (
            <span key={scanner.announcement.id}>
              {t('scanner.scanned', { value: scanner.announcement.value })}
            </span>
          )}
        </p>
      )}
      {children}
    </dialog>
  );
}

function ManualEntry({
  onSubmit,
}: {
  readonly onSubmit: (value: string) => void;
}) {
  const { t } = useTranslation();
  const [text, setText] = useState('');
  const [error, setError] = useState<'empty' | 'invalid' | null>(null);
  const inputRef = useRef<HTMLInputElement>(null);
  const inputId = useId();
  const errorId = useId();

  const submit = (event: FormEvent) => {
    event.preventDefault();
    const typed = text.trim();
    const value = normalizeBarcode(typed);
    if (value === null) {
      setError(typed === '' ? 'empty' : 'invalid');
      inputRef.current?.focus();
      return;
    }
    setError(null);
    setText('');
    onSubmit(value);
  };

  return (
    <form className="list-form scanner__manual" onSubmit={submit} noValidate>
      <div className="field">
        <label htmlFor={inputId} className="setting__label">
          {t('scanner.manual.label')}
        </label>
        <input
          ref={inputRef}
          id={inputId}
          type="text"
          inputMode="numeric"
          autoComplete="off"
          enterKeyHint="done"
          data-testid="scanner-manual-input"
          value={text}
          aria-invalid={error !== null}
          aria-describedby={error ? errorId : undefined}
          onChange={(event) => setText(event.target.value)}
        />
        {error && (
          <p id={errorId} role="alert" className="error-text">
            {t(`scanner.manual.${error}`)}
          </p>
        )}
      </div>
      <button
        type="submit"
        className="button"
        data-testid="scanner-manual-submit"
      >
        {t('scanner.manual.submit')}
      </button>
    </form>
  );
}
