import { describe, expect, it } from 'vitest';
import { makePng } from './api.appearance.fixtures.js';
import {
  appearanceBody,
  FORBIDDEN,
  INTERNAL,
  UNAUTHENTICATED,
  UNKNOWN_IMAGE_ID,
  validation,
  useAppearanceApi,
} from './api.appearance.harness.js';

describe('Appearance API', () => {
  const api = useAppearanceApi();
  const { ctx } = api;

  describe('authorization of every appearance endpoint', () => {
    const endpoints: Record<string, (cookie?: string) => Promise<Response>> = {
      'GET /api/appearance': (cookie) => api.getAppearance(cookie),
      'PUT /api/appearance': (cookie) => api.putMode(cookie, 'seasonal'),
      'PUT /api/appearance/image': async (cookie) =>
        api.upload(cookie, await makePng()),
      'GET /api/appearance/images/:imageId': (cookie) =>
        api.getImage(cookie, UNKNOWN_IMAGE_ID),
    };

    it.each(Object.entries(endpoints))(
      '%s without a session returns 401 and changes nothing',
      async (_name, send) => {
        // Given a household with a saved appearance
        await api.seedUpload(api.cookieA, await makePng());
        const before = api.state(api.h1);

        // When the endpoint is called without a session
        const res = await send(undefined);

        // Then it is rejected as unauthenticated and nothing changed
        expect(res.status).toBe(401);
        expect(await res.text()).toBe(UNAUTHENTICATED);
        expect(api.state(api.h1)).toEqual(before);
      },
    );

    it.each(Object.entries(endpoints))(
      '%s with an invalid session cookie returns 401',
      async (_name, send) => {
        // Given a cookie that is not a session

        // When the endpoint is called with it
        const res = await send('better-auth.session_token=forged.value');

        // Then it is rejected as unauthenticated
        expect(res.status).toBe(401);
        expect(await res.text()).toBe(UNAUTHENTICATED);
      },
    );

    it.each(Object.entries(endpoints))(
      '%s for a user without household membership returns 403 and changes nothing',
      async (_name, send) => {
        // Given a signed-in user who belongs to no household
        const orphan = await api.addMember('orphan@test.com', null);
        const before = [api.state(api.h1), api.state(api.h2)];

        // When the endpoint is called
        const res = await send(orphan);

        // Then it is forbidden and no household changed
        expect(res.status).toBe(403);
        expect(await res.text()).toBe(FORBIDDEN);
        expect([api.state(api.h1), api.state(api.h2)]).toEqual(before);
      },
    );

    it('rejects a malformed request with 401 or 403 before validating it', async () => {
      // Given an anonymous caller and a membership-less user
      const orphan = await api.addMember('orphan@test.com', null);

      // When each sends a malformed mode change and a malformed upload
      const anonymousMode = await api.call('PUT', '/api/appearance', {
        raw: '{',
      });
      const orphanMode = await api.call('PUT', '/api/appearance', {
        cookie: orphan,
        raw: '{',
      });
      const anonymousUpload = await api.uploadRaw(
        '',
        Buffer.from('not multipart'),
        'text/plain',
      );
      const orphanUpload = await api.uploadRaw(
        orphan,
        Buffer.from('not multipart'),
        'text/plain',
      );

      // Then authentication and membership are decided first
      expect(anonymousMode.status).toBe(401);
      expect(orphanMode.status).toBe(403);
      expect(anonymousUpload.status).toBe(401);
      expect(orphanUpload.status).toBe(403);
    });

    it.each([
      [
        'PUT /api/appearance',
        (origin: string) =>
          api.call('PUT', '/api/appearance', {
            cookie: api.cookieA,
            origin,
            json: { mode: 'seasonal' },
          }),
      ],
      [
        'PUT /api/appearance/image',
        async (origin: string) =>
          api.upload(api.cookieA, await makePng(), { origin }),
      ],
    ])(
      '%s from another origin returns 403 and changes nothing',
      async (_n, send) => {
        // Given a member and a cross-site origin
        const before = api.state(api.h1);

        // When the write is sent with that origin
        const res = await send('https://evil.example');

        // Then it is forbidden and nothing changed
        expect(res.status).toBe(403);
        expect(await res.text()).toBe(FORBIDDEN);
        expect(api.state(api.h1)).toEqual(before);
      },
    );
  });

  describe('GET /api/appearance', () => {
    it('for a household with no saved appearance returns 200 with plain and revision 0', async () => {
      // Given a household that never changed its appearance

      // When a member reads it
      const res = await api.getAppearance(api.cookieA);

      // Then the documented default is returned and nothing is written
      expect(res.status).toBe(200);
      expect(res.headers.get('content-type')).toContain('application/json');
      expect(await res.text()).toBe(
        '{"background":{"mode":"plain","imageId":null},"revision":0}',
      );
      expect(api.state(api.h1)).toEqual({
        appearance: undefined,
        images: [],
        counter: 0,
      });
    });

    it('returns the household choice to every member of that household only', async () => {
      // Given a second member of household one and an uploaded background
      const cookieA2 = await api.addMember('a2@test.com', api.h1);
      const uploaded = await api.seedUpload(api.cookieA, await makePng());

      // When members of both households read the appearance
      const sameHousehold = await api.getAppearance(cookieA2);
      const otherHousehold = await api.getAppearance(api.cookieB);

      // Then the first household shares the choice and the other stays plain
      expect(await sameHousehold.json()).toEqual(uploaded);
      expect(await otherHousehold.json()).toEqual(
        appearanceBody('plain', null, 0),
      );
    });

    it('ignores a household identifier supplied by the client', async () => {
      // Given household two has an uploaded background
      await api.seedUpload(api.cookieB, await makePng());

      // When a member of household one names household two in the query and a header
      const res = await api.ctx.get(`/api/appearance?householdId=${api.h2}`, {
        headers: { Cookie: api.cookieA, 'X-Household-Id': api.h2 },
      });

      // Then the response describes their own household
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(appearanceBody('plain', null, 0));
    });
  });

  describe('PUT /api/appearance', () => {
    it('with seasonal returns 200 with the committed revision and announces it once', async () => {
      // Given a household on the default appearance and a subscriber
      const events = api.watch(api.h1);

      // When a member selects seasonal
      const res = await api.putMode(api.cookieA, 'seasonal');

      // Then the committed state is returned, stored, readable and announced
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(appearanceBody('seasonal', null, 1));
      expect(api.state(api.h1).appearance).toMatchObject({
        householdId: api.h1,
        mode: 'seasonal',
        imageId: null,
        revision: 1,
      });
      const read = await api.getAppearance(api.cookieA);
      expect(await read.json()).toEqual(appearanceBody('seasonal', null, 1));
      expect(api.counter()).toBe(1);
      expect(events).toEqual([1]);
    });

    it('increases the revision by one for every committed mode change', async () => {
      // Given a household that changes its mode three times
      const revisions: number[] = [];

      // When the modes alternate
      for (const mode of ['seasonal', 'plain', 'seasonal']) {
        const res = await api.putMode(api.cookieA, mode);
        revisions.push(((await res.json()) as { revision: number }).revision);
      }

      // Then each change advances the revision by one
      expect(revisions).toEqual([1, 2, 3]);
    });

    it('with the already selected default mode returns 200 unchanged without a write or event', async () => {
      // Given a household that is plain by default and a subscriber
      const events = api.watch(api.h1);
      const before = api.state(api.h1);

      // When a member selects plain
      const res = await api.putMode(api.cookieA, 'plain');

      // Then the response is the unchanged default and nothing is written or announced
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(appearanceBody('plain', null, 0));
      expect(api.state(api.h1)).toEqual(before);
      expect(events).toEqual([]);
    });

    it('with the already selected saved mode returns 200 with the same revision and no event', async () => {
      // Given a household on seasonal at revision 1 and a subscriber
      await api.putMode(api.cookieA, 'seasonal');
      const events = api.watch(api.h1);
      const before = api.state(api.h1);

      // When another member selects seasonal again
      const cookieA2 = await api.addMember('a2@test.com', api.h1);
      const res = await api.putMode(cookieA2, 'seasonal');

      // Then the revision, change counter and subscribers are untouched
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual(appearanceBody('seasonal', null, 1));
      expect(api.state(api.h1)).toEqual(before);
      expect(events).toEqual([]);
    });

    it('with uploaded but no retained image returns 400 and changes nothing', async () => {
      // Given a household that never uploaded an image
      await api.putMode(api.cookieA, 'seasonal');
      const events = api.watch(api.h1);
      const before = api.state(api.h1);

      // When a member selects uploaded
      const res = await api.putMode(api.cookieA, 'uploaded');

      // Then it is rejected and the state and revision are unchanged
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(validation('mode'));
      expect(api.state(api.h1)).toEqual(before);
      expect(events).toEqual([]);
    });

    it.each([
      ['an unknown mode', 'sparkly'],
      ['a mode with different casing', 'Plain'],
      ['an empty mode', ''],
      ['a null mode', null],
      ['a numeric mode', 1],
      ['a missing mode', undefined],
    ])('with %s returns 400 and changes nothing', async (_name, mode) => {
      // Given a household with a saved mode
      await api.putMode(api.cookieA, 'seasonal');
      const before = api.state(api.h1);

      // When a member sends the invalid mode
      const res = await api.call('PUT', '/api/appearance', {
        cookie: api.cookieA,
        json: mode === undefined ? {} : { mode },
      });

      // Then it is rejected naming the field and nothing changed
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual(validation('mode'));
      expect(api.state(api.h1)).toEqual(before);
    });

    it.each([
      ['an unexpected field', { mode: 'seasonal', extra: true }],
      ['a client-supplied household', { mode: 'seasonal', householdId: 'x' }],
      ['an array body', []],
      ['a string body', 'plain'],
    ])('with %s returns 400 and changes nothing', async (_name, json) => {
      // Given a household on the default appearance
      const before = api.state(api.h1);

      // When a member sends the body
      const res = await api.call('PUT', '/api/appearance', {
        cookie: api.cookieA,
        json,
      });

      // Then it is rejected and nothing changed
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe('validation_failed');
      expect(api.state(api.h1)).toEqual(before);
    });

    it.each([
      ['malformed JSON', { raw: '{"mode":' }],
      ['an empty body', { raw: '' }],
      [
        'a non-JSON content type',
        { raw: '{"mode":"seasonal"}', contentType: 'text/plain' },
      ],
      [
        'a form content type',
        {
          raw: 'mode=seasonal',
          contentType: 'application/x-www-form-urlencoded',
        },
      ],
    ])('with %s returns 400 and changes nothing', async (_name, send) => {
      // Given a household on the default appearance
      const before = api.state(api.h1);

      // When a member sends the request
      const res = await api.call('PUT', '/api/appearance', {
        cookie: api.cookieA,
        ...send,
      });

      // Then it is rejected and nothing changed
      expect(res.status).toBe(400);
      expect((await res.json()).error.code).toBe('validation_failed');
      expect(api.state(api.h1)).toEqual(before);
    });

    it('keeps the retained image when switching modes and restores it when selecting uploaded again', async () => {
      // Given a household with an uploaded image (revision 1)
      const uploaded = await api.seedUpload(api.cookieA, await makePng());
      const imageId = uploaded.background.imageId!;

      // When it switches to plain, then seasonal, then back to uploaded
      const plain = await api.putMode(api.cookieA, 'plain');
      const seasonal = await api.putMode(api.cookieA, 'seasonal');
      const restored = await api.putMode(api.cookieA, 'uploaded');

      // Then the image id is reported throughout and the revision keeps counting
      expect(await plain.json()).toEqual(appearanceBody('plain', imageId, 2));
      expect(await seasonal.json()).toEqual(
        appearanceBody('seasonal', imageId, 3),
      );
      expect(await restored.json()).toEqual(
        appearanceBody('uploaded', imageId, 4),
      );
      expect(api.state(api.h1).images).toHaveLength(1);
      expect((await api.getImage(api.cookieA, imageId)).status).toBe(200);
    });

    it('keeps two households independent', async () => {
      // Given both households are on the default appearance
      const stateOne = api.state(api.h1);

      // When household two changes its mode
      const res = await api.putMode(api.cookieB, 'seasonal');

      // Then household one is untouched
      expect(await res.json()).toEqual(appearanceBody('seasonal', null, 1));
      expect(api.state(api.h1).appearance).toEqual(stateOne.appearance);
      const read = await api.getAppearance(api.cookieA);
      expect(await read.json()).toEqual(appearanceBody('plain', null, 0));
    });

    it('orders concurrent changes by commit so the last committed one is authoritative', async () => {
      // Given a household with an uploaded image at revision 1
      await api.seedUpload(api.cookieA, await makePng());
      const cookieA2 = await api.addMember('a2@test.com', api.h1);

      // When two members change the mode at the same time
      const [first, second] = await Promise.all([
        api.putMode(api.cookieA, 'plain'),
        api.putMode(cookieA2, 'seasonal'),
      ]);

      // Then both commit with distinct consecutive revisions and a read returns the later one
      const bodies = [await first.json(), await second.json()] as Array<
        ReturnType<typeof appearanceBody>
      >;
      expect([first.status, second.status]).toEqual([200, 200]);
      expect(bodies.map((b) => b.revision).sort()).toEqual([2, 3]);
      const latest = bodies.find((b) => b.revision === 3)!;
      const read = await api.getAppearance(api.cookieA);
      expect(await read.json()).toEqual(latest);
    });

    it('when the first save fails returns the safe 500 and leaves the default state, counter and sync mode untouched', async () => {
      // Given storage that rejects the first appearance row and a subscriber
      const events = api.watch(api.h1);
      const syncBefore = api.synchronousPragma();
      ctx.h.sqlite.exec(
        `CREATE TRIGGER fail_save BEFORE INSERT ON household_appearance
         BEGIN SELECT RAISE(ABORT, 'disk-detail-xyz'); END`,
      );

      // When a member selects seasonal
      const res = await api.putMode(api.cookieA, 'seasonal');

      // Then the safe error is returned and nothing was committed or announced
      expect(res.status).toBe(500);
      expect(await res.text()).toBe(INTERNAL);
      expect(api.state(api.h1)).toEqual({
        appearance: undefined,
        images: [],
        counter: 0,
      });
      expect(events).toEqual([]);
      expect(api.synchronousPragma()).toBe(syncBefore);
      const read = await api.getAppearance(api.cookieA);
      expect(await read.json()).toEqual(appearanceBody('plain', null, 0));

      // And once storage recovers the same request commits revision 1
      ctx.h.sqlite.exec('DROP TRIGGER fail_save');
      const retry = await api.putMode(api.cookieA, 'seasonal');
      expect(await retry.json()).toEqual(appearanceBody('seasonal', null, 1));
      expect(api.counter()).toBe(1);
    });

    it('when a later save fails returns the safe 500 and keeps the previous mode, revision and counter', async () => {
      // Given a household on seasonal and storage that rejects appearance updates
      await api.putMode(api.cookieA, 'seasonal');
      const events = api.watch(api.h1);
      const before = api.state(api.h1);
      const syncBefore = api.synchronousPragma();
      ctx.h.sqlite.exec(
        `CREATE TRIGGER fail_save BEFORE UPDATE ON household_appearance
         BEGIN SELECT RAISE(ABORT, 'disk-detail-xyz'); END`,
      );

      // When a member selects plain
      const res = await api.putMode(api.cookieA, 'plain');

      // Then the safe error is returned and the committed state is preserved
      expect(res.status).toBe(500);
      expect(await res.text()).toBe(INTERNAL);
      expect(api.state(api.h1)).toEqual(before);
      expect(events).toEqual([]);
      expect(api.synchronousPragma()).toBe(syncBefore);
      const read = await api.getAppearance(api.cookieA);
      expect(await read.json()).toEqual(appearanceBody('seasonal', null, 1));
    });

    it('restores the connection sync mode after a successful write', async () => {
      // Given the connection's normal sync mode
      const syncBefore = api.synchronousPragma();

      // When a write commits
      const res = await api.putMode(api.cookieA, 'seasonal');

      // Then the stronger mode used for the commit is not left behind
      expect(res.status).toBe(200);
      expect(api.synchronousPragma()).toBe(syncBefore);
    });
  });
});
