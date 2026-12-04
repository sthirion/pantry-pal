import { Hono } from 'hono';
import { secureHeaders } from 'hono/secure-headers';
import { APP_VERSION } from './app-version.js';
import { createAuth } from './auth.js';
import { registerAuthRoutes } from './auth-routes.js';
import type { Auth } from './auth.js';
import type { Config } from './config.js';
import type { AppDatabase } from './db/database.js';
import { handleError, notFoundResponse } from './errors.js';
import { originCheck } from './origin-check.js';
import { HouseholdEventHub } from './realtime/household-event-hub.js';
import { registerAppearanceRoutes } from './routes/appearance.js';
import { registerBarcodeRoutes } from './routes/barcodes.js';
import { registerEventRoutes } from './routes/events.js';
import { registerItemRoutes } from './routes/items.js';
import { registerListRoutes } from './routes/lists.js';
import { registerNotificationRoutes } from './routes/notifications.js';
import { registerSyncRoutes } from './routes/sync.js';
import { AppearanceService } from './services/appearance-service.js';
import { BarcodeService } from './services/barcode-service.js';
import { ItemService } from './services/item-service.js';
import { ListService } from './services/list-service.js';
import { NotificationService } from './services/notification-service.js';
import type {
  NotificationServiceOptions,
  Schedule,
} from './services/notification-service.js';
import type { ItemChangeSink } from './services/notification-events.js';
import { createWebPushTransport, PushSender } from './services/push-sender.js';
import type { NotificationLog, PushTransport } from './services/push-sender.js';
import { PushSubscriptionStore } from './services/push-subscription-store.js';
import { SuggestionService } from './services/suggestion-service.js';
import { SyncService } from './services/sync-service.js';
import { isApiPath, serveStatic } from './static.js';

/** Seams for tests: the push service, the grouping timers, the retry wait and the log. */
export interface NotificationOptions {
  transport?: PushTransport;
  schedule?: Schedule;
  sleep?: (ms: number) => Promise<void>;
  log?: NotificationLog;
}

export interface AppOptions {
  config: Config;
  /** When set, authentication (/api/auth/*, /api/me) is mounted on this database. */
  db?: AppDatabase;
  /** Receives the version of every applied write; defaults to a private hub. */
  eventHub?: HouseholdEventHub;
  /** Server clock in epoch milliseconds, for tests. */
  now?: () => number;
  /** Replaces the real push transport, timers and log, for tests. */
  notifications?: NotificationOptions;
  /** Lets tests (and later stories) mount routes before the 404/static fallback. */
  registerRoutes?: (app: Hono, deps: { auth?: Auth; db?: AppDatabase }) => void;
}

/** The sink that groups accepted changes into push notifications; none when push is not configured. */
function createNotificationSink(
  config: Config,
  db: AppDatabase,
  store: PushSubscriptionStore,
  now: (() => number) | undefined,
  options: NotificationOptions,
): ItemChangeSink | undefined {
  if (!config.vapid) return undefined;
  const sender = new PushSender({
    vapid: config.vapid,
    transport: options.transport ?? createWebPushTransport(),
    ledger: store,
    now,
    sleep: options.sleep,
    log: options.log,
  });
  const serviceOptions: NotificationServiceOptions = {
    now,
    schedule: options.schedule,
    log: options.log,
  };
  const service = new NotificationService(db, store, sender, serviceOptions);
  return (batch) => service.accept(batch);
}

export function createApp({
  config,
  db,
  eventHub = new HouseholdEventHub(),
  now,
  notifications = {},
  registerRoutes,
}: AppOptions): Hono {
  const app = new Hono();

  app.use(
    secureHeaders({
      strictTransportSecurity: 'max-age=31536000; includeSubDomains',
      contentSecurityPolicy: {
        defaultSrc: ["'self'"],
        imgSrc: ["'self'", 'blob:'],
        // The barcode decoder compiles WebAssembly; this does not allow eval.
        scriptSrc: ["'self'", "'wasm-unsafe-eval'"],
      },
    }),
  );
  app.use(originCheck(config.publicOrigin));
  // Hono's own onError only receives `Error` instances; map any other thrown value here.
  app.use(async (c, next) => {
    try {
      await next();
    } catch (err) {
      if (err instanceof Error) throw err;
      return handleError(err, c);
    }
  });

  app.get('/api/health', (c) => c.json({ status: 'ok', version: APP_VERSION }));
  const auth = db && createAuth(config, db);
  if (auth && db) {
    const store = new PushSubscriptionStore(db, now);
    const sink = createNotificationSink(config, db, store, now, notifications);
    registerAuthRoutes(app, auth, db);
    registerListRoutes(app, {
      auth,
      db,
      lists: new ListService(db, eventHub, now, sink),
    });
    registerItemRoutes(app, {
      auth,
      db,
      items: new ItemService(db, eventHub, now, sink),
    });
    registerNotificationRoutes(app, { auth, db, store, vapid: config.vapid });
    registerAppearanceRoutes(app, {
      auth,
      db,
      appearance: new AppearanceService(db, eventHub, now),
    });
    registerBarcodeRoutes(app, {
      auth,
      db,
      barcodes: new BarcodeService(db, eventHub, now),
    });
    registerEventRoutes(app, { auth, db, hub: eventHub });
    registerSyncRoutes(app, {
      auth,
      db,
      sync: new SyncService(db),
      suggestions: new SuggestionService(db, now, eventHub),
    });
  }
  registerRoutes?.(app, { auth, db });

  app.notFound((c) => {
    const isRead = c.req.method === 'GET' || c.req.method === 'HEAD';
    if (isRead && config.staticDir && !isApiPath(c.req.path)) {
      return serveStatic(c, config.staticDir);
    }
    return notFoundResponse(c);
  });
  app.onError(handleError);

  return app;
}
