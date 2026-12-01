import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import {
  useNotificationSetting,
  type NotificationPhase,
} from '../hooks/useNotificationSetting';

const BLOCKED_PHASES: readonly NotificationPhase[] = [
  'checking',
  'unsupported',
  'denied',
];

/** The status line to announce, or `null` while the browser state is still being read. */
function statusKey(
  phase: NotificationPhase,
  busy: boolean,
  pendingRemoval: boolean,
): string | null {
  if (busy) return 'working';
  if (phase === 'checking') return null;
  if (phase === 'off' && pendingRemoval) return 'pendingRemoval';
  return phase;
}

/** The per-device switch for push notifications, with its state and any problem announced as text. */
export function NotificationSetting() {
  const { t } = useTranslation();
  const { phase, problem, pendingRemoval, busy, toggle } =
    useNotificationSetting();
  const switchId = useId();
  const descriptionId = useId();
  const statusId = useId();
  const key = statusKey(phase, busy, pendingRemoval);

  return (
    <div className="setting">
      <div className="setting__row">
        <div className="setting__text">
          <label htmlFor={switchId} className="setting__label">
            {t('settings.notifications.label')}
          </label>
          <p id={descriptionId} className="muted setting__description">
            {t('settings.notifications.description')}
          </p>
        </div>
        <input
          id={switchId}
          type="checkbox"
          role="switch"
          className="switch"
          checked={phase === 'on'}
          disabled={busy || BLOCKED_PHASES.includes(phase)}
          aria-describedby={`${descriptionId} ${statusId}`}
          onChange={(event) => toggle(event.currentTarget.checked)}
        />
      </div>
      <p id={statusId} role="status" className="muted setting__status">
        {key && t(`settings.notifications.status.${key}`)}
      </p>
      {problem && (
        <p role="alert" className="error-text">
          {t(`settings.notifications.problem.${problem}`)}
        </p>
      )}
    </div>
  );
}
