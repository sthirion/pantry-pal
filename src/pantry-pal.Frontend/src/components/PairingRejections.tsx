import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { liveQuery } from 'dexie';
import { db } from '../services/db';
import type { PairingRejection } from '../services/db';

/**
 * One persistent alert per scanned pairing the server rejected. It stays across reloads until dismissed;
 * dismissing deletes its stored row, so the row's presence is the "not dismissed" flag.
 */
export function PairingRejections() {
  const { t } = useTranslation();
  const [rejections, setRejections] = useState<readonly PairingRejection[]>([]);

  useEffect(() => {
    const subscription = liveQuery(async () =>
      (await db.pairingRejections.toArray()).sort((a, b) =>
        a.recordedAt.localeCompare(b.recordedAt),
      ),
    ).subscribe({
      next: setRejections,
      error: () => setRejections([]),
    });
    return () => subscription.unsubscribe();
  }, []);

  if (rejections.length === 0) return null;
  return (
    <section className="recovery" aria-label={t('scanner.pairingHeading')}>
      <ul className="list-rows">
        {rejections.map(({ barcode, name, status }) => (
          <li key={barcode} className="list-row recovery__entry">
            <p role="alert" className="error-text">
              {t('scanner.pairingRejected', { barcode, name, status })}
            </p>
            <button
              type="button"
              className="button button--secondary"
              aria-label={t('scanner.pairingDismissLabel', { barcode })}
              onClick={() => void db.pairingRejections.delete(barcode)}
            >
              {t('scanner.pairingDismiss')}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}
