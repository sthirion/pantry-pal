// Pantry Pal service worker: caches the app shell so the installed app opens offline and shows push notifications.
// API requests are never cached here; offline data is handled by the app's own sync layer.
const SHELL_CACHE = 'pantry-pal-shell-v1';
// Every seasonal background is fetched at install so a season can change offline before it was ever shown.
// Keep in step with BACKGROUND_ASSET_URLS in src/services/backgroundAssets.ts (a test compares them).
const BACKGROUND_URLS = [
  '/backgrounds/spring.svg',
  '/backgrounds/summer.svg',
  '/backgrounds/fall.jpg',
  '/backgrounds/winter.jpg',
  '/backgrounds/valentines.svg',
  '/backgrounds/easter.svg',
  '/backgrounds/memorial-day.svg',
  '/backgrounds/independence-day.svg',
  '/backgrounds/friends-day.svg',
  '/backgrounds/labor-day.svg',
  '/backgrounds/halloween.svg',
  '/backgrounds/thanksgiving.svg',
  '/backgrounds/christmas.jpg',
  '/backgrounds/new-year.svg',
];
const SHELL_URLS = [
  '/',
  '/manifest.webmanifest',
  '/icons/icon.svg',
  ...BACKGROUND_URLS,
];

const ASSETS_PREFIX = '/assets/';
// Written by the build (vite.config.ts).
const ASSET_MANIFEST_URL = '/asset-manifest.json';

const LISTS_PATH = '/lists';
const LIST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;
const MAX_TEXT_LENGTH = 3000;
// Shown when a push arrives without usable content; it names no household, list or item.
const GENERIC_MESSAGE = {
  title: 'Pantry Pal',
  body: 'Your shared lists have changed.',
};

function isPlainObject(value) {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// One live list opens that list; several lists, a deleted list or a malformed list reference open the lists screen.
function pathForLists(lists) {
  if (!Array.isArray(lists)) return LISTS_PATH;
  const ids = new Set();
  for (const entry of lists) {
    if (!isPlainObject(entry) || typeof entry.id !== 'string') {
      return LISTS_PATH;
    }
    if (entry.deleted === true || !LIST_ID_PATTERN.test(entry.id)) {
      return LISTS_PATH;
    }
    ids.add(entry.id);
  }
  return ids.size === 1 ? `${LISTS_PATH}/${[...ids][0]}` : LISTS_PATH;
}

// Expected payload: { title, body, lists?: [{ id, deleted? }], badge?: number }.
function readPushMessage(event) {
  let payload;
  try {
    payload = event.data ? event.data.json() : undefined;
  } catch {
    payload = undefined;
  }
  if (
    !isPlainObject(payload) ||
    typeof payload.title !== 'string' ||
    typeof payload.body !== 'string'
  ) {
    return { ...GENERIC_MESSAGE, path: LISTS_PATH };
  }
  return {
    title: payload.title.slice(0, MAX_TEXT_LENGTH),
    body: payload.body.slice(0, MAX_TEXT_LENGTH),
    path: pathForLists(payload.lists),
    badge: payload.badge,
  };
}

// The Badging API is missing in some browsers and can be refused; neither may break the notification.
async function applyBadge(count) {
  if (!Number.isInteger(count) || count < 0) return;
  try {
    if (count > 0) await self.navigator.setAppBadge?.(count);
    else await self.navigator.clearAppBadge?.();
  } catch {
    // Ignored: the badge is an extra.
  }
}

// Only the lists screen and a single list can be opened from a notification, whatever its data says.
function safePath(data) {
  const path = isPlainObject(data) ? data.path : undefined;
  if (typeof path === 'string' && path.startsWith(`${LISTS_PATH}/`)) {
    return LIST_ID_PATTERN.test(path.slice(LISTS_PATH.length + 1))
      ? path
      : LISTS_PATH;
  }
  return LISTS_PATH;
}

async function openApp(path) {
  const target = new URL(path, self.location.origin).href;
  const windows = await self.clients.matchAll({
    type: 'window',
    includeUncontrolled: true,
  });
  for (const client of windows) {
    if (new URL(client.url).origin !== self.location.origin) continue;
    try {
      await client.focus();
      return await client.navigate(target);
    } catch {
      // This window cannot be steered; try the next one, then open a new window.
    }
  }
  return self.clients.openWindow(target);
}

function filesOfBuild(manifest) {
  return new Set(
    Object.values(manifest).flatMap((entry) =>
      [entry.file, ...(entry.css ?? []), ...(entry.assets ?? [])].map(
        (file) => `/${file}`,
      ),
    ),
  );
}

// Every deploy renames the hashed files, so the ones the current build no longer has would pile up forever.
async function pruneAssets(cache) {
  try {
    const response = await fetch(ASSET_MANIFEST_URL, { cache: 'no-store' });
    if (!response.ok) return;
    const current = filesOfBuild(await response.json());
    // A manifest naming no asset at all is not a build's; deleting on its word would empty the cache.
    if (![...current].some((path) => path.startsWith(ASSETS_PREFIX))) return;
    const outdated = (await cache.keys()).filter((request) => {
      const { pathname } = new URL(request.url);
      return pathname.startsWith(ASSETS_PREFIX) && !current.has(pathname);
    });
    await Promise.all(outdated.map((request) => cache.delete(request)));
  } catch {
    // Offline or an unreadable manifest: keep everything and try again at the next navigation.
  }
}

async function refreshShell(shell) {
  const cache = await caches.open(SHELL_CACHE);
  await cache.put('/', shell);
  await pruneAssets(cache);
}

self.addEventListener('push', (event) => {
  const message = readPushMessage(event);
  event.waitUntil(
    Promise.all([
      self.registration.showNotification(message.title, {
        body: message.body,
        icon: '/icons/icon-192.png',
        data: { path: message.path },
      }),
      applyBadge(message.badge),
    ]),
  );
});

self.addEventListener('notificationclick', (event) => {
  event.notification.close();
  event.waitUntil(openApp(safePath(event.notification.data)));
});

self.addEventListener('install', (event) => {
  event.waitUntil(
    caches
      .open(SHELL_CACHE)
      .then((cache) => cache.addAll(SHELL_URLS))
      .then(() => self.skipWaiting()),
  );
});

self.addEventListener('activate', (event) => {
  event.waitUntil(
    caches
      .keys()
      .then((keys) =>
        Promise.all(
          keys
            .filter((key) => key !== SHELL_CACHE)
            .map((key) => caches.delete(key)),
        ),
      )
      .then(() => self.clients.claim()),
  );
});

self.addEventListener('fetch', (event) => {
  const { request } = event;
  const url = new URL(request.url);
  if (request.method !== 'GET' || url.origin !== self.location.origin) return;
  if (url.pathname.startsWith('/api/')) return;

  if (request.mode === 'navigate') {
    // Keep the offline shell current even when a deploy does not change this worker.
    event.respondWith(
      fetch(request).then(
        (response) => {
          if (
            response.ok &&
            response.headers.get('Content-Type')?.includes('text/html')
          ) {
            event.waitUntil(refreshShell(response.clone()));
          }
          return response;
        },
        () => caches.match('/').then((cached) => cached ?? Response.error()),
      ),
    );
    return;
  }

  // Static assets: serve from cache, refresh in the background.
  event.respondWith(
    caches.open(SHELL_CACHE).then(async (cache) => {
      const cached = await cache.match(request);
      const refresh = fetch(request)
        .then((response) => {
          if (response.ok) void cache.put(request, response.clone());
          return response;
        })
        .catch(() => undefined);
      return cached ?? (await refresh) ?? Response.error();
    }),
  );
});
