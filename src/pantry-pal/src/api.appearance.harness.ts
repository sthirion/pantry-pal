import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, expect } from 'vitest';
import { createHousehold, createUser } from './admin-commands.js';
import { ORIGIN, useHarness } from './api.harness.js';
import { multipartBody, type Part } from './api.appearance.fixtures.js';
import {
  changeCounter,
  householdAppearance,
  householdAppearanceImage,
  householdMember,
} from './db/schema.js';
import { HouseholdEventHub } from './realtime/household-event-hub.js';

export const FORBIDDEN =
  '{"error":{"code":"forbidden","message":"Forbidden."}}';
export const UNAUTHENTICATED =
  '{"error":{"code":"unauthenticated","message":"Authentication required."}}';
export const NOT_FOUND =
  '{"error":{"code":"not_found","message":"Not found."}}';
export const INTERNAL =
  '{"error":{"code":"internal_error","message":"An unexpected error occurred."}}';

export const UUID =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const UNKNOWN_IMAGE_ID = '0192f0c2-0000-7000-8000-0000000000ff';

const PASSWORD = 'correct horse';
const NOW = Date.parse('2026-12-01T12:00:00.000Z');

export type Mode = 'plain' | 'seasonal' | 'uploaded';

export interface AppearanceBody {
  background: { mode: Mode; imageId: string | null };
  revision: number;
}

export const appearanceBody = (
  mode: Mode,
  imageId: string | null,
  revision: number,
): AppearanceBody => ({ background: { mode, imageId }, revision });

export function validation(...paths: string[]) {
  return {
    error: {
      code: 'validation_failed',
      message: 'Request is invalid.',
      details: paths.map((path) => ({ path, message: expect.any(String) })),
    },
  };
}

type RequestBody = NonNullable<RequestInit['body']>;

export interface Send {
  cookie?: string;
  /** `null` omits the header. */
  origin?: string | null;
  json?: unknown;
  raw?: string;
  contentType?: string;
  body?: RequestBody;
  /** Required by fetch when `body` is a stream. */
  duplex?: 'half';
}

export interface UploadOptions {
  type?: string;
  filename?: string;
  field?: string;
  origin?: string | null;
}

let ipCounter = 0;
const nextIp = () => `198.51.101.${(ipCounter += 1) % 250}`;

/** Boots the app with two households, one signed-in member each, and helpers for the appearance API. */
export function useAppearanceApi() {
  const hub = new HouseholdEventHub();
  const unsubscribers: Array<() => void> = [];
  const ctx = useHarness({ eventHub: hub, now: () => NOW });

  const api = {
    ctx,
    h1: '',
    h2: '',
    /** Member of household one. */
    cookieA: '',
    /** Member of household two. */
    cookieB: '',
    watch,
    call,
    getAppearance: (cookie?: string) =>
      call('GET', '/api/appearance', { cookie }),
    putMode: (cookie: string | undefined, mode: unknown) =>
      call('PUT', '/api/appearance', { cookie, json: { mode } }),
    upload,
    uploadRaw: (cookie: string, body: Buffer, contentType: string) =>
      call('PUT', '/api/appearance/image', { cookie, body, contentType }),
    uploadParts: (cookie: string, parts: Part[]) => {
      const { body, contentType } = multipartBody(parts);
      return call('PUT', '/api/appearance/image', {
        cookie,
        body,
        contentType,
      });
    },
    getImage: (cookie: string | undefined, imageId: string) =>
      call('GET', `/api/appearance/images/${imageId}`, { cookie }),
    seedUpload,
    addMember,
    counter,
    state,
    synchronousPragma,
  };

  function watch(householdId: string): number[] {
    const versions: number[] = [];
    unsubscribers.push(
      hub.subscribe(householdId, (version) => versions.push(version)),
    );
    return versions;
  }

  function headers(o: Send): Record<string, string> {
    const result: Record<string, string> = {};
    if (o.cookie) result.Cookie = o.cookie;
    if (o.origin !== null) result.Origin = o.origin ?? ORIGIN;
    const hasBody = o.json !== undefined || o.raw !== undefined || o.body;
    if (hasBody) {
      result['Content-Type'] = o.contentType ?? 'application/json';
    }
    return result;
  }

  function call(method: string, path: string, o: Send = {}): Promise<Response> {
    let body: RequestBody | undefined = o.body;
    if (o.raw !== undefined) body = o.raw;
    else if (o.json !== undefined) body = JSON.stringify(o.json);
    const init: RequestInit & { duplex?: 'half' } = {
      method,
      headers: headers(o),
      body,
      duplex: o.duplex,
    };
    return ctx.get(path, init);
  }

  function upload(
    cookie: string | undefined,
    bytes: Buffer,
    o: UploadOptions = {},
  ): Promise<Response> {
    const form = new FormData();
    form.append(
      o.field ?? 'file',
      new Blob([new Uint8Array(bytes)], { type: o.type ?? 'image/png' }),
      o.filename ?? 'background.png',
    );
    // No Content-Type: fetch adds the multipart boundary itself.
    return ctx.get('/api/appearance/image', {
      method: 'PUT',
      headers: {
        ...(cookie && { Cookie: cookie }),
        ...(o.origin !== null && { Origin: o.origin ?? ORIGIN }),
      },
      body: form,
    });
  }

  /** Uploads `bytes` as `cookie`'s household image and expects it to be accepted. */
  async function seedUpload(
    cookie: string,
    bytes: Buffer,
    type = 'image/png',
  ): Promise<AppearanceBody> {
    const res = await upload(cookie, bytes, { type });
    expect(res.status).toBe(200);
    return (await res.json()) as AppearanceBody;
  }

  function counter(): number {
    return ctx.h.db
      .select()
      .from(changeCounter)
      .where(eq(changeCounter.id, 1))
      .get()!.value;
  }

  /** Everything the API persists for one household, image bytes included. */
  function state(householdId: string) {
    return {
      appearance: ctx.h.db
        .select()
        .from(householdAppearance)
        .where(eq(householdAppearance.householdId, householdId))
        .get(),
      images: ctx.h.db
        .select()
        .from(householdAppearanceImage)
        .where(eq(householdAppearanceImage.householdId, householdId))
        .all(),
      counter: counter(),
    };
  }

  /** The connection's `synchronous` pragma, which each write raises and must restore. */
  function synchronousPragma(): number {
    return ctx.h.sqlite.pragma('synchronous', { simple: true }) as number;
  }

  async function signIn(email: string): Promise<string> {
    const res = await ctx.get('/api/auth/sign-in/email', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Forwarded-For': nextIp(),
      },
      body: JSON.stringify({ email, password: PASSWORD }),
    });
    expect(res.status).toBe(200);
    return res.headers
      .getSetCookie()
      .map((c) => c.split(';')[0])
      .join('; ');
  }

  /** Adds a signed-in user to a household, or to none (`null`) to model a user without membership. */
  async function addMember(
    email: string,
    householdId: string | null,
  ): Promise<string> {
    const userId = await createUser(
      ctx.h.db,
      { email, name: email.split('@')[0], household: householdId ?? api.h1 },
      () => Promise.resolve(PASSWORD),
    );
    if (householdId === null) {
      ctx.h.db
        .delete(householdMember)
        .where(eq(householdMember.userId, userId))
        .run();
    }
    return signIn(email);
  }

  afterEach(() => {
    unsubscribers.splice(0).forEach((unsubscribe) => unsubscribe());
  });

  beforeEach(async () => {
    api.h1 = createHousehold(ctx.h.db, { name: 'Household One' });
    api.h2 = createHousehold(ctx.h.db, { name: 'Household Two' });
    api.cookieA = await addMember('a1@test.com', api.h1);
    api.cookieB = await addMember('b1@test.com', api.h2);
  });

  return api;
}
