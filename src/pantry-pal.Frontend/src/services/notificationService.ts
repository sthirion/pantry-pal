import { apiRequest } from './apiClient';
import type {
  NotificationSettings,
  SaveSubscriptionRequest,
  SaveSubscriptionResponse,
  VapidKeyResponse,
} from './notifications.types';

const BASE_URL = '/api/notifications';

export const notificationService = {
  getPublicKey: () =>
    apiRequest<VapidKeyResponse>(`${BASE_URL}/vapid-public-key`),
  saveSubscription: (request: SaveSubscriptionRequest) =>
    apiRequest<SaveSubscriptionResponse>(`${BASE_URL}/subscriptions`, {
      method: 'POST',
      body: request,
    }),
  getSettings: (endpoint: string) =>
    apiRequest<NotificationSettings>(
      `${BASE_URL}/settings?endpoint=${encodeURIComponent(endpoint)}`,
    ),
  removeSubscription: (endpoint: string) =>
    apiRequest<undefined>(`${BASE_URL}/subscriptions`, {
      method: 'DELETE',
      body: { endpoint },
    }),
};
