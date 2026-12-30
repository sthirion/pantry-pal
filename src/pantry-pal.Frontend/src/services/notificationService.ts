import { apiRequest } from './apiClient';
import { expectNoContent, expectResponse } from './invalidResponse';
import type {
  NotificationSettings,
  SaveSubscriptionRequest,
  SaveSubscriptionResponse,
  VapidKeyResponse,
} from './notifications.types';

const BASE_URL = '/api/notifications';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

const isStringOrNull = (value: unknown): boolean =>
  value === null || typeof value === 'string';

const isVapidKey = (value: unknown): value is VapidKeyResponse =>
  isRecord(value) &&
  typeof value.publicKey === 'string' &&
  typeof value.applicationServerKeyId === 'string';

const isSavedSubscription = (
  value: unknown,
): value is SaveSubscriptionResponse =>
  isRecord(value) &&
  typeof value.subscriptionId === 'string' &&
  value.enabled === true;

const isSettings = (value: unknown): value is NotificationSettings =>
  isRecord(value) &&
  typeof value.enabled === 'boolean' &&
  isStringOrNull(value.subscriptionId) &&
  isStringOrNull(value.applicationServerKeyId) &&
  typeof value.pendingRemoteRemoval === 'boolean';

export const notificationService = {
  getPublicKey: async () =>
    expectResponse(
      await apiRequest<unknown>(`${BASE_URL}/vapid-public-key`),
      isVapidKey,
    ),
  saveSubscription: async (request: SaveSubscriptionRequest) =>
    expectResponse(
      await apiRequest<unknown>(`${BASE_URL}/subscriptions`, {
        method: 'POST',
        body: request,
      }),
      isSavedSubscription,
    ),
  getSettings: async (endpoint: string) =>
    expectResponse(
      await apiRequest<unknown>(
        `${BASE_URL}/settings?endpoint=${encodeURIComponent(endpoint)}`,
      ),
      isSettings,
    ),
  removeSubscription: async (endpoint: string) =>
    expectNoContent(
      await apiRequest<unknown>(`${BASE_URL}/subscriptions`, {
        method: 'DELETE',
        body: { endpoint },
      }),
    ),
};
