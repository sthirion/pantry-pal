import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDevicePreferences } from '../hooks/useDevicePreferences';
import { setScannerEnabled } from '../services/devicePreferences';

/** The per-device switch for the header scanner; it stays off, with the reason shown, when the browser will not store it. */
export function ScannerSetting() {
  const { t } = useTranslation();
  const { scannerEnabled } = useDevicePreferences();
  const [blocked, setBlocked] = useState(false);
  const switchId = useId();
  const descriptionId = useId();

  return (
    <div className="setting">
      <div className="setting__row">
        <div className="setting__text">
          <label htmlFor={switchId} className="setting__label">
            {t('settings.scanner.enableLabel')}
          </label>
          <p id={descriptionId} className="muted setting__description">
            {t('settings.scanner.enableDescription')}
          </p>
        </div>
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          className="switch"
          checked={scannerEnabled}
          aria-describedby={descriptionId}
          onChange={(event) =>
            setBlocked(!setScannerEnabled(event.currentTarget.checked))
          }
        />
      </div>
      {blocked && (
        <p role="alert" className="error-text">
          {t('settings.scanner.enableBlocked')}
        </p>
      )}
    </div>
  );
}
