import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useDevicePreferences } from '../hooks/useDevicePreferences';
import { useSeasonClock } from '../hooks/useSeasonClock';
import { CLIMATE_SEASONS, type Hemisphere } from '../services/appearance.types';
import { isWithinClimateRange } from '../services/appearanceSeasons';
import { updateDevicePreferences } from '../services/devicePreferences';
import { locateHemisphere } from '../services/hemisphereLocation';
import { ChoiceOption } from './ChoiceOption';

const HEMISPHERES: readonly Hemisphere[] = ['northern', 'southern'];

type Lookup = 'idle' | 'locating' | 'failed';

/** The hemisphere and, when the clock is outside the seasonal calendar, the season for seasonal backgrounds on this device. */
export function SeasonSetting() {
  const { t } = useTranslation();
  const { hemisphere, hemisphereSource, manualSeason } = useDevicePreferences();
  const now = useSeasonClock();
  const outOfRange = !isWithinClimateRange(now);
  const [lookup, setLookup] = useState<Lookup>('idle');
  const mounted = useRef(true);
  // A manual choice made while a lookup is running wins over its result.
  const lookupId = useRef(0);
  const name = useId();
  const descriptionId = useId();
  const seasonId = useId();
  const seasonHintId = useId();

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const findLocation = () => {
    const id = (lookupId.current += 1);
    setLookup('locating');
    locateHemisphere().then(
      (found) => {
        if (id !== lookupId.current) return;
        updateDevicePreferences({
          hemisphere: found,
          hemisphereSource: 'location',
        });
        if (mounted.current) setLookup('idle');
      },
      () => {
        if (id === lookupId.current && mounted.current) setLookup('failed');
      },
    );
  };

  const statusKey =
    lookup === 'locating'
      ? 'locating'
      : lookup === 'failed'
        ? 'failed'
        : hemisphereSource === 'location'
          ? 'located'
          : null;

  return (
    <>
      <fieldset className="setting-group" aria-describedby={descriptionId}>
        <legend>{t('settings.appearance.seasons.legend')}</legend>
        <p id={descriptionId} className="muted setting__description">
          {t('settings.appearance.seasons.description')}
        </p>
        {HEMISPHERES.map((option) => (
          <ChoiceOption
            key={option}
            name={name}
            value={option}
            checked={hemisphere === option}
            onSelect={() => {
              lookupId.current += 1;
              setLookup('idle');
              updateDevicePreferences({
                hemisphere: option,
                hemisphereSource: 'manual',
              });
            }}
          >
            {t(`settings.appearance.seasons.hemispheres.${option}`)}
          </ChoiceOption>
        ))}
        <div className="setting__actions">
          <button
            type="button"
            className="button button--secondary"
            disabled={lookup === 'locating'}
            onClick={findLocation}
          >
            {t('settings.appearance.seasons.useLocation')}
          </button>
        </div>
        <p role="status" className="muted setting__status">
          {statusKey && t(`settings.appearance.seasons.location.${statusKey}`)}
        </p>
      </fieldset>

      {outOfRange && (
        <div className="field">
          <label htmlFor={seasonId} className="setting__label">
            {t('settings.appearance.seasons.manualLabel')}
          </label>
          <select
            id={seasonId}
            value={manualSeason ?? ''}
            aria-describedby={seasonHintId}
            onChange={(event) =>
              updateDevicePreferences({
                manualSeason:
                  CLIMATE_SEASONS.find(
                    (season) => season === event.currentTarget.value,
                  ) ?? null,
              })
            }
          >
            <option value="">
              {t('settings.appearance.seasons.notChosen')}
            </option>
            {CLIMATE_SEASONS.map((season) => (
              <option key={season} value={season}>
                {t(`settings.appearance.seasons.names.${season}`)}
              </option>
            ))}
          </select>
          <p id={seasonHintId} className="muted setting__description">
            {t('settings.appearance.seasons.outOfRange')}
          </p>
        </div>
      )}
    </>
  );
}
