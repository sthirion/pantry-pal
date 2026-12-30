import { useTranslation } from 'react-i18next';

interface Props {
  readonly className?: string;
}

/** Says that a change could not be saved on this device; it stays until the member tries again or leaves. */
export function NotSavedAlert({ className }: Props) {
  const { t } = useTranslation();
  return (
    <p
      role="alert"
      className={className ? `error-text ${className}` : 'error-text'}
    >
      {t('common.notSaved')}
    </p>
  );
}
