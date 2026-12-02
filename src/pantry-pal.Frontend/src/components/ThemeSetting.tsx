import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { useDevicePreferences } from '../hooks/useDevicePreferences';
import { THEME_PREFERENCES } from '../services/appearance.types';
import { updateDevicePreferences } from '../services/devicePreferences';
import { ChoiceOption } from './ChoiceOption';

/** The colour theme of this device. It works offline and never touches the household's background. */
export function ThemeSetting() {
  const { t } = useTranslation();
  const { theme } = useDevicePreferences();
  const name = useId();
  const descriptionId = useId();
  return (
    <fieldset className="setting-group" aria-describedby={descriptionId}>
      <legend>{t('settings.appearance.theme.legend')}</legend>
      <p id={descriptionId} className="muted setting__description">
        {t('settings.appearance.theme.description')}
      </p>
      {THEME_PREFERENCES.map((option) => (
        <ChoiceOption
          key={option}
          name={name}
          value={option}
          checked={theme === option}
          onSelect={() => updateDevicePreferences({ theme: option })}
        >
          {t(`settings.appearance.theme.options.${option}`)}
        </ChoiceOption>
      ))}
    </fieldset>
  );
}
