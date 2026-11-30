import 'fake-indexeddb/auto';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ListMutationResponse, ShoppingList } from '@pantry-pal/shared';
import { clearAllStores, db, type OutboxEntry } from './db';
import {
  blockListUpdate,
  dismissListReview,
  isListMutationResponse,
  mergePendingFields,
  parseListRejection,
  putServerList,
  resubmitListAttempt,
  settleListUpdate,
} from './listRecovery';
import { nextSendable } from './outbox';
import type {
  ListReviewRecord,
  QueuedMutation,
  UpdateListMutation,
} from './outbox.types';

beforeEach(clearAllStores);

const row = (over: Partial<ShoppingList> = {}): ShoppingList => ({
  id: 'l1',
  name: 'Market',
  favorite: false,
  color: null,
  version: 10,
  listRevision: 3,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
  ...over,
});

const update = (
  changes: UpdateListMutation['changes'],
  over: Partial<UpdateListMutation> = {},
): UpdateListMutation => ({
  id: 'm1',
  kind: 'updateList',
  listId: 'l1',
  baseListRevision: 3,
  changes,
  ...over,
});

const reply = (
  mutation: UpdateListMutation,
  list: ShoppingList,
  over: Partial<ListMutationResponse> = {},
): ListMutationResponse => ({
  mutationId: mutation.id,
  list,
  listRevision: list.listRevision,
  version: list.version,
  appliedFields: [],
  conflicts: [],
  replayed: false,
  ...over,
});

const queue = async (mutation: QueuedMutation) =>
  db.outbox.add({ mutation } as OutboxEntry);
const queued = async () => await db.outbox.orderBy('seq').toArray();
const reviewOf = async (key: string) => db.listConflicts.get(key);

describe('isListMutationResponse', () => {
  const colorEdit = update({ color: 'red' });
  const applied = (over: Partial<ListMutationResponse> = {}) =>
    reply(colorEdit, row({ color: 'red', listRevision: 4, version: 11 }), {
      appliedFields: ['color'],
      ...over,
    });

  it('accepts a fresh outcome that applied the attempted field', () => {
    expect(isListMutationResponse(applied(), colorEdit)).toBe(true);
  });

  it('accepts a conflict whose server value the list holds', () => {
    const response = reply(colorEdit, row({ color: 'blue', listRevision: 4 }), {
      conflicts: [
        { field: 'color', attemptedValue: 'red', serverValue: 'blue' },
      ],
    });

    expect(isListMutationResponse(response, colorEdit)).toBe(true);
  });

  it('accepts an outcome that applied nothing because the list already held the value', () => {
    const response = reply(colorEdit, row({ color: 'red', listRevision: 3 }));

    expect(isListMutationResponse(response, colorEdit)).toBe(true);
  });

  it('compares a renamed field with the name as the server normalizes it', () => {
    const rename = update({ name: '  Bulk   buy ' });
    const response = reply(rename, row({ name: 'Bulk buy', listRevision: 4 }), {
      appliedFields: ['name'],
    });

    expect(isListMutationResponse(response, rename)).toBe(true);
  });

  it('accepts a replay although the list has moved on since', () => {
    const response = applied({
      replayed: true,
      list: row({ color: 'green', listRevision: 9, version: 30 }),
      listRevision: 9,
      version: 30,
    });

    expect(isListMutationResponse(response, colorEdit)).toBe(true);
  });

  it.each([
    ['no body', undefined],
    ['null', null],
    ['a string', 'ok'],
    ['an empty object', {}],
  ])('rejects %s', (_name, body) => {
    expect(isListMutationResponse(body, colorEdit)).toBe(false);
  });

  it.each([
    ['another mutation id', { mutationId: 'other' }],
    [
      'a list of another id',
      { list: row({ id: 'l2', color: 'red', listRevision: 4 }) },
    ],
    [
      'a list row without the favourite',
      {
        list: {
          ...row({ color: 'red', listRevision: 4 }),
          favorite: undefined,
        },
      },
    ],
    [
      'a list row with an unknown colour',
      { list: row({ color: 'mauve' as never, listRevision: 4 }) },
    ],
    ['a list revision that differs from the list row', { listRevision: 7 }],
    [
      'a list older than the edit base',
      { list: row({ color: 'red', listRevision: 2 }), listRevision: 2 },
    ],
    ['a version below the list row version', { version: 5 }],
    ['a non-boolean replayed flag', { replayed: 'no' as never }],
    ['no applied fields array', { appliedFields: undefined as never }],
    ['an unknown applied field', { appliedFields: ['position'] as never }],
    [
      'an applied field the edit never changed',
      { appliedFields: ['favorite'] as never },
    ],
    [
      'a duplicated applied field',
      { appliedFields: ['color', 'color'] as never },
    ],
    [
      'an applied value the list does not hold',
      { list: row({ color: 'blue', listRevision: 4 }) },
    ],
    [
      'a deleted list',
      {
        list: row({
          color: 'red',
          listRevision: 4,
          deletedAt: '2026-01-02T00:00:00.000Z',
        }),
      },
    ],
    [
      'an applied field that also conflicts',
      {
        conflicts: [
          { field: 'color', attemptedValue: 'red', serverValue: 'red' },
        ],
      },
    ],
    [
      'a conflict with another attempted value',
      {
        appliedFields: [],
        list: row({ color: 'blue', listRevision: 4 }),
        conflicts: [
          { field: 'color', attemptedValue: 'green', serverValue: 'blue' },
        ],
      },
    ],
    [
      'a conflict whose server value the list does not hold',
      {
        appliedFields: [],
        list: row({ color: 'blue', listRevision: 4 }),
        conflicts: [
          { field: 'color', attemptedValue: 'red', serverValue: 'teal' },
        ],
      },
    ],
    [
      'a field that is neither applied nor in conflict',
      { appliedFields: [], list: row({ color: 'blue', listRevision: 4 }) },
    ],
    [
      'applied fields without an advanced revision',
      { list: row({ color: 'red', listRevision: 3 }), listRevision: 3 },
    ],
  ])('rejects %s', (_name, over) => {
    expect(isListMutationResponse({ ...applied(), ...over }, colorEdit)).toBe(
      false,
    );
  });
});

describe('parseListRejection', () => {
  it.each(['BASE_VERSION_EXPIRED', 'BASE_VERSION_AHEAD', 'MUTATION_ID_REUSED'])(
    'keeps the stable code %s as the reason',
    (code) => {
      expect(parseListRejection(409, { error: { code } })).toMatchObject({
        reason: code,
        status: 409,
      });
    },
  );

  it.each([
    ['an unknown code', { error: { code: 'name_taken' } }],
    ['no error', {}],
    ['no body', undefined],
  ])('reports %s as a plain rejection', (_name, body) => {
    expect(parseListRejection(409, body).reason).toBe('rejected');
  });

  it('returns the server list sent with a complete row', () => {
    const list = row({ listRevision: 8 });

    expect(
      parseListRejection(409, { error: { code: 'BASE_VERSION_AHEAD' }, list })
        .list,
    ).toEqual(list);
  });

  it('ignores an incomplete list row', () => {
    expect(
      parseListRejection(409, { error: { code: 'x' }, list: { id: 'l1' } })
        .list,
    ).toBeUndefined();
  });

  it('reads the validation details of a 400', () => {
    const body = {
      error: {
        code: 'validation_failed',
        details: [
          { path: 'changes.color', message: 'Bad.' },
          { path: 3, message: 'skipped' },
        ],
      },
    };

    expect(parseListRejection(400, body).details).toEqual([
      { path: 'changes.color', message: 'Bad.' },
    ]);
  });

  it('ignores details of any other status', () => {
    const body = { error: { details: [{ path: 'name', message: 'Bad.' }] } };

    expect(parseListRejection(409, body).details).toEqual([]);
  });
});

describe('mergePendingFields', () => {
  const server = row({ name: 'Server', favorite: true, color: 'blue' });
  const local = row({ name: 'Mine', favorite: false, color: 'red' });

  it('takes the server row when nothing is queued', () => {
    expect(mergePendingFields(server, local, undefined)).toEqual(server);
    expect(mergePendingFields(server, local, new Set())).toEqual(server);
  });

  it('takes the server row when there is no local row', () => {
    expect(mergePendingFields(server, undefined, new Set(['name']))).toEqual(
      server,
    );
  });

  it('keeps only the fields that still have a queued edit', () => {
    expect(mergePendingFields(server, local, new Set(['color']))).toEqual({
      ...server,
      color: 'red',
    });
    expect(
      mergePendingFields(server, local, new Set(['name', 'favorite'])),
    ).toEqual({ ...server, name: 'Mine', favorite: false });
  });

  it('reads a server row that lacks the new fields with the defaults', () => {
    const old = { ...server } as Partial<ShoppingList>;
    delete old.favorite;
    delete old.color;
    delete old.listRevision;

    expect(
      mergePendingFields(old as ShoppingList, undefined, undefined),
    ).toMatchObject({ favorite: false, color: null, listRevision: 1 });
  });
});

describe('putServerList', () => {
  it('stores the server row when nothing is queued for the list', async () => {
    await db.lists.put(row({ name: 'Old' }));

    await putServerList(row({ name: 'New', listRevision: 5 }));

    expect(await db.lists.get('l1')).toMatchObject({
      name: 'New',
      listRevision: 5,
    });
  });

  it('keeps the field that still has a queued edit', async () => {
    await db.lists.put(row({ color: 'red' }));
    await queue(update({ color: 'red' }));

    await putServerList(row({ name: 'New', color: 'blue', listRevision: 5 }));

    expect(await db.lists.get('l1')).toMatchObject({
      name: 'New',
      color: 'red',
      listRevision: 5,
    });
  });

  it('leaves the row alone while the whole list is queued as a create', async () => {
    await db.lists.put(row({ name: 'Local', version: 0 }));
    await queue({
      id: 'c1',
      kind: 'putList',
      listId: 'l1',
      body: { name: 'Local', changedAt: '2026-01-01T00:00:00.000Z' },
    });

    await putServerList(row({ name: 'Server' }));

    expect((await db.lists.get('l1'))?.name).toBe('Local');
  });

  it('stores a list the device does not have yet', async () => {
    await putServerList(row({ id: 'l9', name: 'Fresh' }));

    expect(await db.lists.get('l9')).toMatchObject({ name: 'Fresh' });
  });

  it('leaves the row alone while the list is queued for deletion', async () => {
    const deletedAt = '2026-01-02T00:00:00.000Z';
    await db.lists.put(row({ name: 'Local', deletedAt }));
    await queue({
      id: 'd1',
      kind: 'deleteList',
      listId: 'l1',
      changedAt: deletedAt,
    });

    await putServerList(row({ name: 'Server' }));

    expect(await db.lists.get('l1')).toMatchObject({
      name: 'Local',
      deletedAt,
    });
  });
});

describe('settleListUpdate', () => {
  it('removes the accepted edit from the queue and takes the server row', async () => {
    await db.lists.put(row({ color: 'red' }));
    const mutation = update({ color: 'red' });
    const seq = await queue(mutation);
    const server = row({ color: 'red', listRevision: 4, version: 11 });

    await settleListUpdate(
      { seq, mutation },
      mutation,
      reply(mutation, server, { appliedFields: ['color'] }),
    );

    expect(await queued()).toEqual([]);
    expect(await db.lists.get('l1')).toMatchObject({
      color: 'red',
      listRevision: 4,
      version: 11,
    });
  });

  it('bases the next unsent edit of an applied field on the returned revision', async () => {
    const first = update({ color: 'red' }, { id: 'm1' });
    const seq = await queue(first);
    await queue(update({ color: 'blue' }, { id: 'm2' }));
    await queue(update({ name: 'Bulk' }, { id: 'm3' }));
    const server = row({ color: 'red', listRevision: 4 });

    await settleListUpdate(
      { seq, mutation: first },
      first,
      reply(first, server, { appliedFields: ['color'] }),
    );

    expect(
      (await queued()).map((e) => [
        e.mutation.id,
        (e.mutation as UpdateListMutation).baseListRevision,
      ]),
    ).toEqual([
      ['m2', 4],
      ['m3', 3],
    ]);
  });

  it('rebases the next edit of each applied field and retires its review entry', async () => {
    const mutation = update({ name: 'Bulk', color: 'red' });
    const seq = await queue(mutation);
    await queue(update({ name: 'Bulk 2' }, { id: 'm2' }));
    await queue(update({ color: 'blue' }, { id: 'm3' }));
    await queue(update({ favorite: true }, { id: 'm4' }));
    const old = {
      listId: 'l1',
      kind: 'conflict',
      attemptedValue: 'x',
      recordedAt: '2026-01-01T00:00:00.000Z',
    } as const;
    await db.listConflicts.bulkPut([
      { ...old, key: 'l1:name', field: 'name' },
      { ...old, key: 'l1:color', field: 'color' },
      { ...old, key: 'l1:favorite', field: 'favorite' },
    ]);

    await settleListUpdate(
      { seq, mutation },
      mutation,
      reply(mutation, row({ name: 'Bulk', color: 'red', listRevision: 6 }), {
        appliedFields: ['name', 'color'],
      }),
    );

    expect(
      (await queued()).map((e) => [
        e.mutation.id,
        (e.mutation as UpdateListMutation).baseListRevision,
      ]),
    ).toEqual([
      ['m2', 6],
      ['m3', 6],
      ['m4', 3],
    ]);
    expect((await db.listConflicts.toArray()).map((r) => r.key)).toEqual([
      'l1:favorite',
    ]);
  });

  it('retires an older review entry of an applied field only', async () => {
    const mutation = update({ color: 'red' });
    const seq = await queue(mutation);
    const old = {
      listId: 'l1',
      kind: 'conflict',
      attemptedValue: 'x',
      recordedAt: '2026-01-01T00:00:00.000Z',
    } as const;
    await db.listConflicts.bulkPut([
      { ...old, key: 'l1:color', field: 'color' },
      { ...old, key: 'l1:name', field: 'name' },
    ]);

    await settleListUpdate(
      { seq, mutation },
      mutation,
      reply(mutation, row({ color: 'red', listRevision: 4 }), {
        appliedFields: ['color'],
      }),
    );

    expect((await db.listConflicts.toArray()).map((r) => r.key)).toEqual([
      'l1:name',
    ]);
  });

  it('keeps the attempted value of a lost field for review and shows the server value', async () => {
    await db.lists.put(row({ name: 'Mine' }));
    const mutation = update({ name: 'Mine' });
    const seq = await queue(mutation);
    const server = row({ name: 'Theirs', listRevision: 4 });

    await settleListUpdate(
      { seq, mutation },
      mutation,
      reply(mutation, server, {
        conflicts: [
          { field: 'name', attemptedValue: 'Mine', serverValue: 'Theirs' },
        ],
      }),
    );

    expect(await reviewOf('l1:name')).toMatchObject({
      key: 'l1:name',
      listId: 'l1',
      field: 'name',
      kind: 'conflict',
      attemptedValue: 'Mine',
      serverValue: 'Theirs',
    });
    expect((await db.lists.get('l1'))?.name).toBe('Theirs');
  });

  it('replaces an older review entry of the same field with the newer attempt', async () => {
    const mutation = update({ color: 'green' });
    const seq = await queue(mutation);
    await db.listConflicts.put({
      key: 'l1:color',
      listId: 'l1',
      field: 'color',
      kind: 'conflict',
      attemptedValue: 'red',
      serverValue: 'blue',
      recordedAt: '2026-01-01T00:00:00.000Z',
    });

    await settleListUpdate(
      { seq, mutation },
      mutation,
      reply(mutation, row({ color: 'blue', listRevision: 4 }), {
        conflicts: [
          { field: 'color', attemptedValue: 'green', serverValue: 'blue' },
        ],
      }),
    );

    expect(await db.listConflicts.count()).toBe(1);
    expect((await reviewOf('l1:color'))?.attemptedValue).toBe('green');
  });

  it('keeps a field that still has another queued edit as the member set it', async () => {
    await db.lists.put(row({ color: 'teal' }));
    const first = update({ favorite: true }, { id: 'm1' });
    const seq = await queue(first);
    await queue(update({ color: 'teal' }, { id: 'm2' }));

    await settleListUpdate(
      { seq, mutation: first },
      first,
      reply(first, row({ favorite: true, color: 'red', listRevision: 4 }), {
        appliedFields: ['favorite'],
      }),
    );

    expect(await db.lists.get('l1')).toMatchObject({
      favorite: true,
      color: 'teal',
    });
  });
});

describe('blockListUpdate', () => {
  const rejection = (over = {}) => ({
    reason: 'BASE_VERSION_EXPIRED' as const,
    status: 409,
    details: [],
    ...over,
  });

  it('takes the edit out of the queue and keeps one review entry per field', async () => {
    const mutation = update({ name: 'Bulk' });
    const seq = await queue(mutation);

    await blockListUpdate({ seq, mutation }, mutation, rejection());

    expect(await queued()).toEqual([]);
    expect(await reviewOf('l1:name')).toMatchObject({
      listId: 'l1',
      field: 'name',
      kind: 'blocked',
      attemptedValue: 'Bulk',
      reason: 'BASE_VERSION_EXPIRED',
      status: 409,
      seq,
    });
  });

  it('keeps the validation details and the server revision with the entry', async () => {
    const mutation = update({ color: 'red' });
    const seq = await queue(mutation);
    const details = [{ path: 'changes.color', message: 'Bad.' }];

    await blockListUpdate(
      { seq, mutation },
      mutation,
      rejection({
        reason: 'rejected',
        status: 400,
        details,
        list: row({ listRevision: 9 }),
      }),
    );

    expect(await reviewOf('l1:color')).toMatchObject({
      reason: 'rejected',
      status: 400,
      details,
      serverListRevision: 9,
    });
  });

  it('refreshes the list from the row the server sent', async () => {
    await db.lists.put(row({ name: 'Mine' }));
    const mutation = update({ name: 'Mine' });
    const seq = await queue(mutation);

    await blockListUpdate(
      { seq, mutation },
      mutation,
      rejection({ list: row({ name: 'Server', listRevision: 9 }) }),
    );

    expect((await db.lists.get('l1'))?.name).toBe('Server');
  });

  it('keeps one entry per field of an edit, with the name as the server normalizes it', async () => {
    const mutation = update({ name: '  Bulk   buy ', color: 'red' });
    const seq = await queue(mutation);

    await blockListUpdate({ seq, mutation }, mutation, rejection());

    const records = await db.listConflicts.toArray();
    expect(records).toMatchObject([
      { key: 'l1:color', attemptedValue: 'red', seq },
      { key: 'l1:name', attemptedValue: 'Bulk buy', seq },
    ]);
    expect(records[0]).not.toHaveProperty('details');
    expect(records[0]).not.toHaveProperty('serverListRevision');
  });

  it('leaves the local row as it is when the server sent none', async () => {
    await db.lists.put(row({ name: 'Mine' }));
    const mutation = update({ name: 'Mine' });
    const seq = await queue(mutation);

    await blockListUpdate({ seq, mutation }, mutation, rejection());

    expect((await db.lists.get('l1'))?.name).toBe('Mine');
  });

  it('holds later edits of the blocked field but not of another field', async () => {
    const blocked = update({ name: 'Bulk' }, { id: 'm1' });
    const seq = await queue(blocked);
    await queue(update({ name: 'Bulk 2' }, { id: 'm2' }));
    await queue(update({ favorite: true }, { id: 'm3' }));

    await blockListUpdate({ seq, mutation: blocked }, blocked, rejection());

    expect((await nextSendable())?.mutation.id).toBe('m3');
  });
});

describe('dismissListReview', () => {
  const record = (over: Partial<ListReviewRecord> = {}): ListReviewRecord => ({
    key: 'l1:color',
    listId: 'l1',
    field: 'color',
    kind: 'conflict',
    attemptedValue: 'red',
    serverValue: 'blue',
    recordedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  });

  it('drops a conflict and keeps the server value', async () => {
    await db.lists.put(row({ color: 'blue' }));
    await db.listConflicts.put(record());

    await dismissListReview('l1:color');

    expect(await db.listConflicts.count()).toBe(0);
    expect((await db.lists.get('l1'))?.color).toBe('blue');
  });

  it('drops a blocked edit and lets the next edit of that field go, based on the server revision', async () => {
    await db.listConflicts.put(
      record({ kind: 'blocked', reason: 'rejected', serverListRevision: 9 }),
    );
    await queue(update({ color: 'green' }, { id: 'later' }));

    await dismissListReview('l1:color');

    expect((await queued()).map((e) => e.mutation)).toMatchObject([
      { id: 'later', baseListRevision: 9 },
    ]);
  });

  it('leaves the queue alone when the entry has no server revision', async () => {
    await db.listConflicts.put(record({ kind: 'blocked', reason: 'rejected' }));
    await queue(update({ color: 'green' }, { id: 'later' }));

    await dismissListReview('l1:color');

    expect((await queued()).map((e) => e.mutation)).toMatchObject([
      { id: 'later', baseListRevision: 3 },
    ]);
  });

  it('rebases only the edit of the dismissed field', async () => {
    await db.listConflicts.put(
      record({ kind: 'blocked', reason: 'rejected', serverListRevision: 9 }),
    );
    await queue(update({ name: 'Other' }, { id: 'name-edit' }));
    await queue(update({ color: 'green' }, { id: 'color-edit' }));

    await dismissListReview('l1:color');

    expect(
      (await queued()).map((e) => [
        e.mutation.id,
        (e.mutation as UpdateListMutation).baseListRevision,
      ]),
    ).toEqual([
      ['name-edit', 3],
      ['color-edit', 9],
    ]);
  });

  it('removes only the entry it was asked for', async () => {
    await db.listConflicts.bulkPut([
      record(),
      record({ key: 'l1:name', field: 'name', attemptedValue: 'Mine' }),
    ]);

    await dismissListReview('l1:color');

    expect((await db.listConflicts.toArray()).map((r) => r.key)).toEqual([
      'l1:name',
    ]);
  });

  it('does nothing for an entry that is gone', async () => {
    await expect(dismissListReview('l1:color')).resolves.toBeUndefined();
  });
});

describe('resubmitListAttempt', () => {
  const record = (over: Partial<ListReviewRecord> = {}): ListReviewRecord => ({
    key: 'l1:color',
    listId: 'l1',
    field: 'color',
    kind: 'conflict',
    attemptedValue: 'red',
    serverValue: 'blue',
    recordedAt: '2026-01-01T00:00:00.000Z',
    ...over,
  });

  it('queues the attempted value as a new mutation from the current revision and shows it', async () => {
    await db.lists.put(row({ color: 'blue', listRevision: 7 }));
    await db.listConflicts.put(record());

    await resubmitListAttempt('l1:color');

    const [entry] = await queued();
    expect(entry?.mutation).toEqual({
      id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      kind: 'updateList',
      listId: 'l1',
      baseListRevision: 7,
      changes: { color: 'red' },
    });
    expect((await db.lists.get('l1'))?.color).toBe('red');
    expect(await db.listConflicts.count()).toBe(0);
  });

  it.each([
    ['name', 'Bulk', { name: 'Bulk' }],
    ['favorite', true, { favorite: true }],
    ['color', null, { color: null }],
  ] as const)(
    'resubmits the %s field with only that field',
    async (field, value, changes) => {
      await db.lists.put(
        row({ name: 'Server', favorite: false, color: 'blue' }),
      );
      await db.listConflicts.put(
        record({ key: `l1:${field}`, field, attemptedValue: value }),
      );

      await resubmitListAttempt(`l1:${field}`);

      expect((await queued())[0]?.mutation).toMatchObject({ changes });
    },
  );

  it('queues nothing when the list already holds the attempted value', async () => {
    await db.lists.put(row({ color: 'red' }));
    await db.listConflicts.put(record());

    await resubmitListAttempt('l1:color');

    expect(await queued()).toEqual([]);
    expect(await db.listConflicts.count()).toBe(0);
  });

  it('keeps the entry when the list is no longer stored', async () => {
    await db.listConflicts.put(record());

    await resubmitListAttempt('l1:color');

    expect(await queued()).toEqual([]);
    expect(await db.listConflicts.count()).toBe(1);
  });

  it('bases a retried edit on the list revision when it is newer than the one the rejection reported', async () => {
    await db.lists.put(row({ color: 'blue', listRevision: 12 }));
    await db.listConflicts.put(
      record({
        kind: 'blocked',
        reason: 'BASE_VERSION_EXPIRED',
        serverListRevision: 9,
      }),
    );

    await resubmitListAttempt('l1:color');

    expect((await queued())[0]?.mutation).toMatchObject({
      baseListRevision: 12,
    });
  });

  it('shows a resubmitted name at once with a new change time', async () => {
    await db.lists.put(row({ name: 'Server' }));
    await db.listConflicts.put(
      record({
        key: 'l1:name',
        field: 'name',
        attemptedValue: 'Mine',
        serverValue: 'Server',
      }),
    );

    await resubmitListAttempt('l1:name');

    const stored = await db.lists.get('l1');
    expect(stored?.name).toBe('Mine');
    expect(stored?.updatedAt).not.toBe('2026-01-01T00:00:00.000Z');
    expect((await queued())[0]?.mutation).toMatchObject({
      changes: { name: 'Mine' },
    });
  });

  it('does not change the change time when a field other than the name is resubmitted', async () => {
    await db.lists.put(row({ color: 'blue' }));
    await db.listConflicts.put(record());

    await resubmitListAttempt('l1:color');

    expect((await db.lists.get('l1'))?.updatedAt).toBe(
      '2026-01-01T00:00:00.000Z',
    );
  });

  it('queues a retried blocked edit at the end when its old queue place is taken', async () => {
    await db.lists.put(row({ color: 'blue' }));
    const taken = await queue(update({ name: 'Other' }, { id: 'later' }));
    await db.listConflicts.put(
      record({
        kind: 'blocked',
        reason: 'rejected',
        serverListRevision: 9,
        seq: taken,
      }),
    );

    await resubmitListAttempt('l1:color');

    const entries = await queued();
    expect(entries.map((e) => e.mutation.id)).toEqual([
      'later',
      expect.any(String),
    ]);
    expect(entries[1]?.mutation).toMatchObject({
      changes: { color: 'red' },
      baseListRevision: 9,
    });
  });

  it('keeps the entry when the list was deleted', async () => {
    await db.lists.put(row({ deletedAt: '2026-01-02T00:00:00.000Z' }));
    await db.listConflicts.put(record());

    await resubmitListAttempt('l1:color');

    expect(await queued()).toEqual([]);
    expect(await db.listConflicts.count()).toBe(1);
  });

  it('bases a retried blocked edit on the newer of the list and server revision, in its old queue place', async () => {
    await db.lists.put(row({ color: 'blue', listRevision: 3 }));
    const blockedSeq = await queue(update({ color: 'green' }, { id: 'old' }));
    await queue(update({ name: 'Other' }, { id: 'later' }));
    await db.outbox.delete(blockedSeq);
    await db.listConflicts.put(
      record({
        kind: 'blocked',
        reason: 'BASE_VERSION_EXPIRED',
        serverListRevision: 9,
        seq: blockedSeq,
      }),
    );

    await resubmitListAttempt('l1:color');

    const entries = await queued();
    expect(entries.map((e) => e.seq)).toEqual([blockedSeq, blockedSeq + 1]);
    expect(entries[0]?.mutation).toMatchObject({
      baseListRevision: 9,
      changes: { color: 'red' },
    });
    expect(entries[1]?.mutation.id).toBe('later');
  });

  it('does nothing for an entry that is gone', async () => {
    await expect(resubmitListAttempt('l1:color')).resolves.toBeUndefined();
  });
});
