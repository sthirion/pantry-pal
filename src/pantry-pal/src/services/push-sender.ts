import { sendNotification } from 'web-push';
import type { PushNotificationPayload } from '@pantry-pal/shared';
import type { VapidConfig, VapidKeyPair } from '../config.js';
import type { PushSubscriptionRow } from './push-subscription-store.js';

/** Structured, content-free log line: an event name and numbers or fixed words only, never endpoints, keys or names. */
export type NotificationLog = (
  event: string,
  fields?: Record<string, string | number>,
) => void;

export const defaultNotificationLog: NotificationLog = (event, fields) => {
  console.warn(JSON.stringify({ event, ...fields }));
};

export interface PushTarget {
  endpoint: string;
  p256dh: string;
  auth: string;
}

/** One HTTP handoff to a push service; resolves its status, or 0 when it could not be reached or timed out. */
export interface PushTransport {
  send(
    target: PushTarget,
    body: string,
    vapid: { subject: string; publicKey: string; privateKey: string },
    timeoutMs: number,
  ): Promise<number>;
}

const MESSAGE_TTL_SECONDS = 24 * 60 * 60;

function statusOf(error: unknown): number {
  if (typeof error === 'object' && error !== null && 'statusCode' in error) {
    const { statusCode } = error;
    if (typeof statusCode === 'number') return statusCode;
  }
  return 0;
}

export function createWebPushTransport(): PushTransport {
  return {
    async send(target, body, vapid, timeoutMs) {
      try {
        const result = await sendNotification(
          {
            endpoint: target.endpoint,
            keys: { p256dh: target.p256dh, auth: target.auth },
          },
          body,
          { vapidDetails: vapid, TTL: MESSAGE_TTL_SECONDS, timeout: timeoutMs },
        );
        return result.statusCode;
      } catch (error) {
        return statusOf(error);
      }
    },
  };
}

/**
 * How one send ended: `gone` (404/410, remove the subscription), `rejected` (400), `unauthorized` (401/403,
 * our credentials are refused), `failed` (still failing after the retries), `deferred` (no allowance left, try
 * later) or `unusable` (the subscription's key pair is no longer configured).
 */
export type SendOutcome =
  | 'sent'
  | 'gone'
  | 'rejected'
  | 'unauthorized'
  | 'failed'
  | 'deferred'
  | 'unusable';

/** Waits before the first and second retry; at most three attempts in all. */
export const RETRY_DELAYS_MS = [500, 2000] as const;
/** Wall-clock cap for all attempts and waits of one send. */
export const MAX_SEND_MS = 5000;
export const ATTEMPT_TIMEOUT_MS = 3000;

type Verdict =
  | 'sent'
  | 'gone'
  | 'rejected'
  | 'unauthorized'
  | 'retry'
  | 'failed';

function classify(status: number): Verdict {
  if (status >= 200 && status < 300) return 'sent';
  if (status === 404 || status === 410) return 'gone';
  if (status === 400) return 'rejected';
  if (status === 401 || status === 403) return 'unauthorized';
  if (status === 0 || status === 429 || status >= 500) return 'retry';
  return 'failed';
}

export interface PushSenderOptions {
  vapid: VapidConfig;
  transport: PushTransport;
  /** Counts each attempt against the device's rolling allowance; `false` means none is left. */
  ledger: { tryAcquire(subscriptionId: string): boolean };
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  log?: NotificationLog;
}

const realSleep = (ms: number) =>
  new Promise<void>((resolve) => {
    setTimeout(resolve, ms);
  });

/** Sends one message to one device: picks its key pair, counts every attempt and retries transient failures. */
export class PushSender {
  private readonly now: () => number;
  private readonly sleep: (ms: number) => Promise<void>;
  private readonly log: NotificationLog;

  constructor(private readonly options: PushSenderOptions) {
    this.now = options.now ?? Date.now;
    this.sleep = options.sleep ?? realSleep;
    this.log = options.log ?? defaultNotificationLog;
  }

  async send(
    subscription: PushSubscriptionRow,
    payload: PushNotificationPayload,
  ): Promise<SendOutcome> {
    const pair = this.keyFor(subscription.applicationServerKeyId);
    if (!pair) {
      this.log('push.key_not_configured');
      return 'unusable';
    }
    const { vapid, transport, ledger } = this.options;
    const target: PushTarget = {
      endpoint: subscription.endpoint,
      p256dh: subscription.p256dh,
      auth: subscription.auth,
    };
    const body = JSON.stringify(payload);
    const startedAt = this.now();

    for (let attempt = 0; ; attempt += 1) {
      if (!ledger.tryAcquire(subscription.id)) return 'deferred';
      const remaining = MAX_SEND_MS - (this.now() - startedAt);
      const status = await transport.send(
        target,
        body,
        {
          subject: vapid.subject,
          publicKey: pair.publicKey,
          privateKey: pair.privateKey,
        },
        Math.max(1, Math.min(ATTEMPT_TIMEOUT_MS, remaining)),
      );
      const verdict = classify(status);
      if (verdict !== 'retry') {
        if (verdict !== 'sent') this.log(`push.${verdict}`, { status });
        return verdict;
      }
      const delay = RETRY_DELAYS_MS[attempt];
      if (
        delay === undefined ||
        this.now() - startedAt + delay >= MAX_SEND_MS
      ) {
        this.log('push.failed', { status, attempts: attempt + 1 });
        return 'failed';
      }
      await this.sleep(delay);
    }
  }

  private keyFor(keyId: string): VapidKeyPair | undefined {
    const { active, previous } = this.options.vapid;
    return [active, previous].find((pair) => pair?.id === keyId);
  }
}
