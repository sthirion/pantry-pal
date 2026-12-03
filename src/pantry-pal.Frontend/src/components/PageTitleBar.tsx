import * as backIcon from '@fortawesome/free-solid-svg-icons/faChevronLeft';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router';

/** A page heading with a back button: to the previous page, or to the lists when this page was opened directly. */
export function PageTitleBar({ title }: { readonly title: string }) {
  const { t } = useTranslation();
  const location = useLocation();
  const navigate = useNavigate();
  return (
    <div className="manage-title-bar">
      <button
        type="button"
        className="items-title-bar__back"
        aria-label={t('nav.back')}
        onClick={() => {
          if (location.key !== 'default') void navigate(-1);
          else void navigate('/lists');
        }}
      >
        <svg
          viewBox={`0 0 ${backIcon.width} ${backIcon.height}`}
          width="15"
          height="24"
          fill="currentColor"
          aria-hidden="true"
        >
          <path d={backIcon.svgPathData} />
        </svg>
      </button>
      <h1>{title}</h1>
    </div>
  );
}
