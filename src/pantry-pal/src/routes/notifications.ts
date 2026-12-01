import type { Hono } from 'hono';
import { HTTPException } from 'hono/http-exception';
import {
  notificationSettingsQuerySchema,
  removeSubscriptionBodySchema,
  saveSubscriptionBodySchema,
  updateNotificationSettingsBodySchema,
} from '@pantry-pal/shared';
import type {
  NotificationSettings,
  PushPublicKeyResponse,
  SaveSubscriptionResponse,
} from '@pantry-pal/shared';
import type { Auth } from '../auth.js';
import type { VapidConfig } from '../config.js';
import type { AppDatabase } from '../db/database.js';
import { ValidationError } from '../errors.js';
import { requireHousehold, requireSession } from '../middleware.js';
import type { PushSubscriptionStore } from '../services/push-subscription-store.js';
import { parseJsonBody, parseWith } from '../validation.js';

const NOT_SUBSCRIBED: NotificationSettings = {
  enabled: false,
  subscriptionId: null,
  applicationServerKeyId: null,
  pendingRemoteRemoval: false,
};

/**
 * Mounts `/api/notifications/*`. Every route needs a session and a household, and only ever touches the session
 * user's own subscriptions; the household and user come from the session, never from the request.
 */
export function registerNotificationRoutes(
  app: Hono,
  deps: {
    auth: Auth;
    db: AppDatabase;
    store: PushSubscriptionStore;
    /** Absent until `VAPID_*` is configured; subscribing then answers `404`. */
    vapid?: VapidConfig;
  },
): void {
  const session = requireSession(deps.auth);
  const household = requireHousehold(deps.db);
  const { store, vapid } = deps;

  app.get('/api/notifications/vapid-public-key', session, household, (c) => {
    if (!vapid) throw new HTTPException(404);
    const body: PushPublicKeyResponse = {
      applicationServerKeyId: vapid.active.id,
      publicKey: vapid.active.publicKey,
    };
    return c.json(body);
  });

  app.post(
    '/api/notifications/subscriptions',
    session,
    household,
    async (c) => {
      if (!vapid) throw new HTTPException(404);
      const body = await parseJsonBody(c, saveSubscriptionBodySchema);
      const known = [vapid.active, vapid.previous].some(
        (pair) => pair?.id === body.applicationServerKeyId,
      );
      if (!known) {
        throw new ValidationError([
          {
            path: 'applicationServerKeyId',
            message: 'Must name a configured push key.',
          },
        ]);
      }
      const saved = store.save(c.get('user').id, c.get('householdId'), body);
      const response: SaveSubscriptionResponse = {
        subscriptionId: saved.id,
        enabled: true,
      };
      return c.json(response, saved.created ? 201 : 200);
    },
  );

  app.delete(
    '/api/notifications/subscriptions',
    session,
    household,
    async (c) => {
      const body = await parseJsonBody(c, removeSubscriptionBodySchema);
      store.removeOwn(c.get('user').id, body.endpoint);
      return c.body(null, 204);
    },
  );

  app.get('/api/notifications/settings', session, household, (c) => {
    const { endpoint } = parseWith(
      notificationSettingsQuerySchema,
      c.req.query(),
    );
    const subscription =
      endpoint === undefined
        ? undefined
        : store.findOwn(c.get('user').id, endpoint);
    const settings: NotificationSettings = subscription
      ? {
          ...NOT_SUBSCRIBED,
          enabled: true,
          subscriptionId: subscription.id,
          applicationServerKeyId: subscription.applicationServerKeyId,
        }
      : NOT_SUBSCRIBED;
    return c.json(settings);
  });

  app.put('/api/notifications/settings', session, household, async (c) => {
    const body = await parseJsonBody(c, updateNotificationSettingsBodySchema);
    const userId = c.get('user').id;
    if (!body.enabled) {
      store.removeOwn(userId, body.endpoint);
      return c.json(NOT_SUBSCRIBED);
    }
    // Turning on needs the browser's keys, which only a subscription save carries.
    const subscription = store.findOwn(userId, body.endpoint);
    if (!subscription) throw new HTTPException(404);
    const settings: NotificationSettings = {
      ...NOT_SUBSCRIBED,
      enabled: true,
      subscriptionId: subscription.id,
      applicationServerKeyId: subscription.applicationServerKeyId,
    };
    return c.json(settings);
  });
}
