import { useCallback, useState } from 'react';

/**
 * Runs local writes and remembers which control's write failed, so it can say the change was not saved. The
 * underlying error is dropped on purpose: it is never shown to the member. A new attempt clears the message.
 */
export function useSaveFailure<K extends string | number>() {
  const [failed, setFailed] = useState<K | null>(null);
  const reset = useCallback(() => setFailed(null), []);
  /** Resolves to false when the write failed. */
  const attempt = useCallback(
    async (key: K, write: () => Promise<unknown>): Promise<boolean> => {
      setFailed(null);
      try {
        await write();
        return true;
      } catch {
        setFailed(key);
        return false;
      }
    },
    [],
  );
  return { failed, attempt, reset };
}
