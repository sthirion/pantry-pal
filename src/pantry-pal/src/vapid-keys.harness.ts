import { generateVAPIDKeys } from 'web-push';

export const VAPID_SUBJECT = 'mailto:ops@pantry.example';

/** A fresh valid P-256 VAPID key pair for tests; never a real credential. */
export function newVapidKeys(): { publicKey: string; privateKey: string } {
  return generateVAPIDKeys();
}

/** The `VAPID_*` environment of one configured key pair, as `loadConfig` reads it. */
export function vapidEnv(
  active = newVapidKeys(),
  previous?: { publicKey: string; privateKey: string },
): Record<string, string> {
  return {
    VAPID_SUBJECT,
    VAPID_PUBLIC_KEY: active.publicKey,
    VAPID_PRIVATE_KEY: active.privateKey,
    ...(previous && {
      VAPID_PREVIOUS_PUBLIC_KEY: previous.publicKey,
      VAPID_PREVIOUS_PRIVATE_KEY: previous.privateKey,
    }),
  };
}
