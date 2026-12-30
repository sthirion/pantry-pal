import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { isSessionPayload, authService } from './authService';
import { savePairing, removePairing } from './barcodePairings';
import { clearAllStores, db, setMeta } from './db';
import { InvalidResponseError } from './invalidResponse';
import { deleteSavedName } from './nameDeletion';
import { renameSavedName } from './nameRename';
import { notificationService } from './notificationService';
import { refreshSuggestions } from './suggestions';
import { syncEngine } from './sync-engine';
import { signInFailureFor } from '../hooks/useSignIn';

const AT = '2026-01-01T00:00:00.000Z';
const CODE = '4006381333931';
const HTML = '<html>SECRET-MARKER</html>';
const ME = {
  user: { id: 'u1', name: 'Sam', email: 'sam@example.com' },
  household: { id: 'h1', name: 'The Smiths' },
  sessionExpiresAt: new Date(Date.now() + 86_400_000).toISOString(),
};

function answer(body: unknown, status = 200) {
  const text = typeof body === 'string' ? body : JSON.stringify(body);
  vi.stubGlobal(
    'fetch',
    vi.fn(async () => new Response(status === 204 ? null : text, { status })),
  );
}

const cached = { name: 'Milk', nameKey: 'milk', useCount: 2, lastUsedAt: AT };

beforeEach(async () => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  await clearAllStores();
  await setMeta('householdId', 'h1');
  await db.suggestions.put(cached);
  vi.spyOn(syncEngine, 'sync').mockResolvedValue();
});

describe('invalid reads and online actions', () => {
  it.each([
    ['HTML', HTML],
    ['no suggestions', {}],
    ['a suggestion without a name', { suggestions: [{ useCount: 1 }] }],
    [
      'a wrong count',
      { suggestions: [{ name: 'a', useCount: '1', lastUsedAt: AT }] },
    ],
    [
      'a wrong lastUsedAt',
      { suggestions: [{ name: 'a', useCount: 1, lastUsedAt: 1 }] },
    ],
  ])('keep the cached suggestions for %s', async (_case, body) => {
    answer(body);

    await expect(refreshSuggestions()).rejects.toBeInstanceOf(
      InvalidResponseError,
    );

    expect(await db.suggestions.toArray()).toEqual([cached]);
  });

  it('keep the old name when a rename answers without a suggestion', async () => {
    answer({});

    await expect(renameSavedName('Milk', 'Oat Milk')).rejects.toBeInstanceOf(
      InvalidResponseError,
    );

    expect(await db.suggestions.toArray()).toEqual([cached]);
  });

  it.each([
    ['name_on_list', () => renameSavedName('Milk', 'Oat Milk')],
    ['name_in_use', () => deleteSavedName('Milk')],
  ])('fail generically for a malformed 409 %s body', async (code, act) => {
    answer({ error: { code, details: { lists: [{ id: 1 }] } } }, 409);

    await expect(act()).rejects.toMatchObject({ status: 409 });

    expect(await db.suggestions.count()).toBe(1);
  });

  it.each([
    ['an HTML page', HTML, 200],
    ['an empty 200', '', 200],
    ['a JSON body', {}, 200],
  ])(
    'keep the saved name when its delete answers %s',
    async (_case, body, status) => {
      answer(body, status);

      await expect(deleteSavedName('Milk')).rejects.toBeInstanceOf(
        InvalidResponseError,
      );

      expect(await db.suggestions.count()).toBe(1);
    },
  );

  it('remove the saved name on a 204', async () => {
    answer('', 204);

    await expect(deleteSavedName('Milk')).resolves.toEqual({
      kind: 'deleted',
    });

    expect(await db.suggestions.count()).toBe(0);
  });

  it('store no pairing from a malformed save answer', async () => {
    answer({ pairing: { barcode: CODE } });

    await expect(savePairing(CODE, 'Milk')).rejects.toBeInstanceOf(
      InvalidResponseError,
    );

    expect(await db.barcodes.count()).toBe(0);
  });

  it('keep the pairing when its removal answers a body', async () => {
    await db.barcodes.put({
      barcode: CODE,
      name: 'Milk',
      version: 1,
      updatedAt: AT,
      deletedAt: null,
    });
    answer({});

    await expect(removePairing(CODE)).rejects.toBeInstanceOf(
      InvalidResponseError,
    );

    expect(await db.barcodes.count()).toBe(1);
  });

  it.each([
    ['HTML', HTML],
    ['success false', { success: false }],
    ['nothing documented', {}],
  ])('fail sign-out for %s', async (_case, body) => {
    answer(body);

    await expect(authService.signOut()).rejects.toBeInstanceOf(
      InvalidResponseError,
    );
  });

  it('ignore the sign-in body', async () => {
    answer(HTML);

    await expect(
      authService.signIn({ email: 'a@b.c', password: 'x' }),
    ).resolves.toBeUndefined();
  });

  it('reject the removal when it answers a body', async () => {
    answer({});

    await expect(
      notificationService.removeSubscription('e'),
    ).rejects.toBeInstanceOf(InvalidResponseError);
  });
});

describe('notification answers', () => {
  const save = () =>
    notificationService.saveSubscription({
      applicationServerKeyId: 'k',
      subscription: { endpoint: 'e', keys: { p256dh: 'p', auth: 'a' } },
    });
  const key = () => notificationService.getPublicKey();
  const settings = () => notificationService.getSettings('e');
  const KEY = { publicKey: 'p', applicationServerKeyId: 'k' };
  const SAVED = { subscriptionId: 's1', enabled: true };
  const SETTINGS = {
    enabled: true,
    subscriptionId: 's1',
    applicationServerKeyId: 'k',
    pendingRemoteRemoval: false,
  };

  it.each([
    ['the key', key, KEY],
    ['the saved subscription', save, SAVED],
    ['the settings', settings, SETTINGS],
    [
      'the settings without a subscription',
      settings,
      { ...SETTINGS, subscriptionId: null, applicationServerKeyId: null },
    ],
  ])('accept %s', async (_case, call, body) => {
    answer(body);

    await expect(call()).resolves.toEqual(body);
  });

  it.each([
    ['the key: publicKey', key, { ...KEY, publicKey: 1 }],
    ['the key: its id', key, { ...KEY, applicationServerKeyId: 1 }],
    ['the saved subscription: id', save, { ...SAVED, subscriptionId: 1 }],
    ['the saved subscription: enabled', save, { ...SAVED, enabled: false }],
    ['the settings: enabled', settings, { ...SETTINGS, enabled: 'yes' }],
    ['the settings: id', settings, { ...SETTINGS, subscriptionId: 1 }],
    [
      'the settings: key id',
      settings,
      { ...SETTINGS, applicationServerKeyId: 1 },
    ],
    [
      'the settings: pending removal',
      settings,
      { ...SETTINGS, pendingRemoteRemoval: 'no' },
    ],
  ])('reject a wrong field of %s', async (_case, call, body) => {
    answer(body);

    await expect(call()).rejects.toBeInstanceOf(InvalidResponseError);
  });
});

describe('a malformed session answer', () => {
  const malformed = { ...ME, household: { id: 'h1' } };

  it.each([
    ['user.name', { ...ME, user: { id: 'u1', email: 'a@b.c' } }],
    ['user.email', { ...ME, user: { id: 'u1', name: 'Sam' } }],
    ['household.name', malformed],
  ])('is rejected without %s', (_field, body) => {
    expect(isSessionPayload(body)).toBe(false);
  });

  it('keeps a valid cached session signed in', async () => {
    await db.sessions.put({ id: 'current', me: ME });
    answer(malformed);

    await expect(authService.getMe()).resolves.toEqual(ME);
    expect((await db.sessions.get('current'))?.me).toEqual(ME);
  });

  it('reports an expired cached session and keeps it', async () => {
    const me = { ...ME, sessionExpiresAt: AT };
    await db.sessions.put({ id: 'current', me });
    answer(malformed);

    await expect(authService.getMe()).rejects.toMatchObject({
      name: 'SessionExpiredError',
    });
    expect((await db.sessions.get('current'))?.me).toEqual(me);
  });

  it('gives an error with no cached session', async () => {
    answer(HTML);

    // The `TypeError` of "no verified session" drives the session error screen.
    await expect(authService.getMe()).rejects.toBeInstanceOf(TypeError);
    expect(await db.sessions.count()).toBe(0);
  });

  it('fails sign-in verification with the generic failure', async () => {
    answer(malformed);

    const error = await authService.getVerifiedMe().catch((e: unknown) => e);

    expect(signInFailureFor(error)).toBe('generic');
    expect(await db.sessions.count()).toBe(0);
  });
});
