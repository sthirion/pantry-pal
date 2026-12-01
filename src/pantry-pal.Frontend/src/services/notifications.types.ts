/** `GET /api/notifications/vapid-public-key`: the only key material the browser ever receives. */
export interface VapidKeyResponse {
  readonly publicKey: string;
  readonly applicationServerKeyId: string;
}

export interface SaveSubscriptionRequest {
  readonly subscription: {
    readonly endpoint: string;
    readonly keys: { readonly p256dh: string; readonly auth: string };
  };
  readonly applicationServerKeyId: string;
}

export interface SaveSubscriptionResponse {
  readonly subscriptionId: string;
  readonly enabled: boolean;
}

export interface NotificationSettings {
  readonly enabled: boolean;
  readonly subscriptionId: string | null;
  readonly applicationServerKeyId: string | null;
  readonly pendingRemoteRemoval: boolean;
}

/** What this device's notification switch reflects. */
export type DeviceNotificationState = 'unsupported' | 'denied' | 'off' | 'on';
