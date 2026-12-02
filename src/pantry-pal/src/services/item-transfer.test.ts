import { and, eq, isNull } from 'drizzle-orm';
import { HTTPException } from 'hono/http-exception';
import { beforeEach, describe, expect, it } from 'vitest';
import { nameKey } from '@pantry-pal/shared';
import type { ItemTransferBody } from '@pantry-pal/shared';
import { createDatabase, openSqlite, runMigrations } from '../db/database.js';
import type { AppDatabase } from '../db/database.js';
import {
  itemChange,
  itemTransferReceipt,
  listItem,
  shoppingList,
} from '../db/schema.js';
import { CodedHttpException } from '../errors.js';
import { HouseholdEventHub } from '../realtime/household-event-hub.js';
import { ItemService } from './item-service.js';
import { ABSENT } from './notification-events.js';
import type { ItemChangeBatch, ItemState } from './notification-events.js';

const NOW = Date.parse('2026-11-13T12:00:00.000Z');
const H1 = 'household-1';
const H2 = 'household-2';
const SOURCE_LIST = 'list-source';
const DEST_LIST = 'list-dest';
const OTHER_LIST = 'list-other-household';
const DELETED_LIST = 'list-deleted';
const ACTOR = 'user-actor';
const MILK = 'item-milk';
const FOREIGN = 'item-foreign';
const DEST_NEW = 'item-dest-new';
const ACTIVE: ItemState = { exists: true, active: true, crossedOff: false };
const CROSSED_OFF: ItemState = { exists: true, active: true, crossedOff: true };
const at = (n: number) => new Date(NOW - 100_000 + n * 1000).toISOString();

let db: AppDatabase;
let service: ItemService;
let published: number[];
let batches: ItemChangeBatch[];

function addList(
  id: string,
  householdId: string,
  deletedAt: number | null = null,
) {
  db.insert(shoppingList)
    .values({
      id,
      householdId,
      name: id,
      nameKey: id,
      version: 1,
      createdAt: 1,
      updatedAt: 1,
      deletedAt,
    })
    .run();
}

function put(
  listId: string,
  id: string,
  name: string,
  n: number,
  o: { crossedOff?: boolean; favorite?: boolean } = {},
) {
  service.put(H1, listId, id, {
    name,
    crossedOff: o.crossedOff ?? false,
    changedAt: at(n),
    ...(o.favorite !== undefined && { favorite: o.favorite }),
  });
}

const row = (id: string) =>
  db.select().from(listItem).where(eq(listItem.id, id)).get();

const liveMatch = (listId: string, name: string) =>
  db
    .select()
    .from(listItem)
    .where(
      and(
        eq(listItem.listId, listId),
        eq(listItem.nameKey, nameKey(name)),
        isNull(listItem.deletedAt),
      ),
    )
    .get();

const counter = () =>
  (
    db.$client.prepare('SELECT value FROM change_counter').get() as {
      value: number;
    }
  ).value;

/** Everything a transfer could touch, to prove a rejected one changed nothing. */
const snapshot = () => ({
  items: db
    .select()
    .from(listItem)
    .all()
    .sort((a, b) => a.id.localeCompare(b.id)),
  receipts: db.select().from(itemTransferReceipt).all(),
  journal: db.select().from(itemChange).all(),
  counter: counter(),
});

/** The live active items of a favourite group in position order. */
function order(listId: string, favorite = false): string[] {
  return db
    .select()
    .from(listItem)
    .all()
    .filter(
      (r) =>
        r.listId === listId &&
        r.deletedAt === null &&
        r.crossedOffAt === null &&
        r.favorite === favorite,
    )
    .sort((a, b) => (a.position ?? '￿').localeCompare(b.position ?? '￿'))
    .map((r) => r.id);
}

/** A request as the member previewed it: the source's and the destination match's current revisions. */
function body(
  sourceId: string,
  o: Partial<ItemTransferBody> = {},
): ItemTransferBody {
  const source = row(sourceId);
  const match =
    source && liveMatch(o.destinationListId ?? DEST_LIST, source.name);
  return {
    transferId: 'transfer-1',
    action: 'copy',
    destinationListId: DEST_LIST,
    destinationItemId: DEST_NEW,
    sourceItemRevision: source?.itemRevision ?? 1,
    destinationMatch: match
      ? { itemId: match.id, itemRevision: match.itemRevision }
      : null,
    ...o,
  };
}

const transfer = (
  sourceId: string,
  o: Partial<ItemTransferBody> = {},
  listId = SOURCE_LIST,
) => service.transfer(H1, listId, sourceId, body(sourceId, o), ACTOR);

function thrown(fn: () => unknown): { status: number; code?: string } {
  try {
    fn();
  } catch (err) {
    if (err instanceof CodedHttpException) {
      return { status: err.status, code: err.code };
    }
    if (err instanceof HTTPException) return { status: err.status };
    throw err;
  }
  throw new Error('expected the transfer to be rejected');
}

beforeEach(() => {
  db = createDatabase(openSqlite(':memory:'));
  runMigrations(db);
  const hub = new HouseholdEventHub();
  published = [];
  batches = [];
  hub.subscribe(H1, (version) => published.push(version));
  service = new ItemService(
    db,
    hub,
    () => NOW,
    (batch) => batches.push(batch),
  );
  addList(SOURCE_LIST, H1);
  addList(DEST_LIST, H1);
  addList(DELETED_LIST, H1, 5);
  addList(OTHER_LIST, H2);
  put(SOURCE_LIST, MILK, 'Milk', 1);
  service.put(H2, OTHER_LIST, FOREIGN, {
    name: 'Rice',
    crossedOff: false,
    changedAt: at(2),
  });
  published.length = 0;
  batches.length = 0;
});

describe('ItemService.transfer without a destination match', () => {
  it('Copy_NoMatch_CreatesActiveNonFavouriteItemWithFreshIdAtEndOfGroup', () => {
    put(DEST_LIST, 'item-bananas', 'Bananas', 3);

    const result = transfer(MILK);

    expect(result.destination).toMatchObject({
      id: DEST_NEW,
      listId: DEST_LIST,
      name: 'Milk',
      crossedOffAt: null,
      favorite: false,
      itemRevision: 1,
      deletedAt: null,
    });
    expect(order(DEST_LIST)).toEqual(['item-bananas', DEST_NEW]);
    expect(result.destinationOutcome).toBe('created');
  });

  it('Copy_NoMatch_LeavesTheSourceUnchanged', () => {
    const before = row(MILK);

    const result = transfer(MILK);

    expect(row(MILK)).toEqual(before);
    expect(result.source.deletedAt).toBeNull();
  });

  it('Copy_FavouriteSource_CreatesNonFavouriteItemAtEndOfTheNonFavouriteGroup', () => {
    service.mutate(H1, SOURCE_LIST, MILK, {
      mutationId: 'm-1',
      baseItemRevision: 1,
      changes: { favorite: true },
      favoriteChangedAt: at(10),
    });
    put(DEST_LIST, 'item-dest-fav', 'Bread', 3, { favorite: true });

    const result = transfer(MILK);

    expect([
      result.destination.favorite,
      row(DEST_NEW)!.favoriteIntentAt,
      order(DEST_LIST, true),
      order(DEST_LIST, false),
    ]).toEqual([false, null, ['item-dest-fav'], [DEST_NEW]]);
  });

  it('Move_FavouriteSource_CreatesNonFavouriteDestinationAndRemovesSourceFavourite', () => {
    service.mutate(H1, SOURCE_LIST, MILK, {
      mutationId: 'm-1',
      baseItemRevision: 1,
      changes: { favorite: true },
      favoriteChangedAt: at(10),
    });

    transfer(MILK, { action: 'move' });

    expect([
      row(DEST_NEW)!.favorite,
      row(MILK)!.favorite,
      row(MILK)!.deletedAt,
    ]).toEqual([false, false, NOW]);
  });

  it('Copy_CrossedOffFavouriteSource_CreatesANonFavouriteActiveItem', () => {
    service.mutate(H1, SOURCE_LIST, MILK, {
      mutationId: 'm-1',
      baseItemRevision: 1,
      changes: { crossedOff: true, favorite: true },
      favoriteChangedAt: at(10),
    });

    const result = transfer(MILK);

    const created = row(result.destination.id)!;
    expect({
      crossedOffAt: created.crossedOffAt,
      favorite: created.favorite,
      favoriteIntentAt: created.favoriteIntentAt,
      createdAt: created.createdAt,
      updatedAt: created.updatedAt,
      positionMovedAt: created.positionMovedAt,
    }).toEqual({
      crossedOffAt: null,
      favorite: false,
      favoriteIntentAt: null,
      createdAt: NOW,
      updatedAt: NOW,
      positionMovedAt: null,
    });
  });

  it('Copy_NoMatch_AssignsOneNewVersionAndPublishesIt', () => {
    const before = counter();

    const result = transfer(MILK);

    expect([counter(), result.version, published]).toEqual([
      before + 1,
      before + 1,
      [before + 1],
    ]);
  });

  it('Move_NoMatch_CreatesTheDestinationAndSoftDeletesTheSourceUnderOneVersion', () => {
    const result = transfer(MILK, { action: 'move' });

    expect([
      row(DEST_NEW)!.version,
      row(MILK)!.version,
      row(MILK)!.deletedAt,
      row(MILK)!.favorite,
      result.source.deletedAt,
    ]).toEqual([counter(), counter(), NOW, false, new Date(NOW).toISOString()]);
  });

  it('Move_NoMatch_PublishesASingleVersion', () => {
    transfer(MILK, { action: 'move' });

    expect(published).toEqual([counter()]);
  });

  it('Copy_NameDiffersOnlyByCaseAndWhitespace_IsAMatchNotADuplicate', () => {
    put(DEST_LIST, 'item-dest-milk', '  mILK ', 3);

    const result = transfer(MILK);

    expect([result.destination.id, result.destinationOutcome]).toEqual([
      'item-dest-milk',
      'unchanged',
    ]);
  });

  it('Copy_NameDiffersByAccent_IsNotAMatch', () => {
    put(SOURCE_LIST, 'item-cafe', 'Cafe', 4);
    put(DEST_LIST, 'item-dest-cafe', 'Café', 5);

    const result = transfer('item-cafe');

    expect(result.destinationOutcome).toBe('created');
  });
});

describe('ItemService.transfer onto an active match', () => {
  beforeEach(() => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3, { favorite: true });
    published.length = 0;
  });

  it('Copy_ActiveMatch_ChangesNothingAndPublishesNothing', () => {
    const before = snapshot().items;

    const result = transfer(MILK);

    expect([
      snapshot().items,
      result.destinationOutcome,
      result.destination.id,
      published,
    ]).toEqual([before, 'unchanged', 'item-dest-milk', []]);
  });

  it('Copy_ActiveMatch_KeepsTheMatchFavourite', () => {
    const result = transfer(MILK);

    expect(result.destination.favorite).toBe(true);
  });

  it('Move_ActiveMatch_OnlyRemovesTheSource', () => {
    const match = row('item-dest-milk');

    const result = transfer(MILK, { action: 'move' });

    expect([
      row('item-dest-milk'),
      row(MILK)!.deletedAt,
      result.version,
    ]).toEqual([match, NOW, counter()]);
  });
});

describe('ItemService.transfer onto a crossed-off match', () => {
  it.each([
    ['non-favourite', false],
    ['favourite', true],
  ])(
    'Copy_CrossedOff%sMatch_ActivatesItAtTheTopOfItsOwnGroupKeepingItsFavourite',
    (_label, favorite) => {
      put(DEST_LIST, 'item-a', 'Apples', 3, { favorite });
      put(DEST_LIST, 'item-dest-milk', 'Milk', 4, {
        crossedOff: true,
        favorite,
      });
      put(DEST_LIST, 'item-b', 'Bananas', 5, { favorite });

      const result = transfer(MILK);

      expect([
        order(DEST_LIST, favorite),
        row('item-dest-milk')!.favorite,
        result.destinationOutcome,
        result.destination.crossedOffAt,
      ]).toEqual([
        ['item-dest-milk', 'item-a', 'item-b'],
        favorite,
        'restored',
        null,
      ]);
    },
  );

  it('Copy_CrossedOffMatch_PreservesOtherDestinationDataAndRevisesIt', () => {
    put(DEST_LIST, 'item-dest-milk', 'MILK', 3, { crossedOff: true });
    const before = row('item-dest-milk')!;

    transfer(MILK);

    const after = row('item-dest-milk')!;
    expect({
      name: after.name,
      createdAt: after.createdAt,
      favoriteIntentAt: after.favoriteIntentAt,
      itemRevision: after.itemRevision,
      version: after.version,
    }).toEqual({
      name: 'MILK',
      createdAt: before.createdAt,
      favoriteIntentAt: before.favoriteIntentAt,
      itemRevision: before.itemRevision + 1,
      version: counter(),
    });
  });

  it('Copy_CrossedOffMatch_JournalsTheCrossedOffChangeUnderTheTransferId', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3, { crossedOff: true });

    transfer(MILK);

    const entry = db
      .select()
      .from(itemChange)
      .where(eq(itemChange.itemId, 'item-dest-milk'))
      .all()
      .find((e) => e.mutationId === 'transfer-1');
    expect(entry && JSON.parse(entry.fields)).toEqual(['crossedOff']);
  });

  it('Move_CrossedOffMatch_ActivatesItAndRemovesTheSourceInOneVersion', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3, { crossedOff: true });

    transfer(MILK, { action: 'move' });

    expect([
      row('item-dest-milk')!.version,
      row(MILK)!.version,
      row('item-dest-milk')!.crossedOffAt,
    ]).toEqual([counter(), counter(), null]);
  });

  it('Copy_CrossedOffSource_ActivatesTheMatch', () => {
    service.mutate(H1, SOURCE_LIST, MILK, {
      mutationId: 'm-1',
      baseItemRevision: 1,
      changes: { crossedOff: true },
    });
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3, { crossedOff: true });

    const result = transfer(MILK);

    expect([result.destinationOutcome, row(MILK)!.crossedOffAt]).toEqual([
      'restored',
      expect.any(Number),
    ]);
  });
});

describe('ItemService.transfer commit-time revalidation', () => {
  it('Copy_SourceChangedSincePreview_RejectsWithConflictAndChangesNothing', () => {
    const stale = body(MILK);
    service.mutate(H1, SOURCE_LIST, MILK, {
      mutationId: 'm-1',
      baseItemRevision: 1,
      changes: { crossedOff: true },
    });
    const before = snapshot();

    const error = thrown(() =>
      service.transfer(H1, SOURCE_LIST, MILK, stale, ACTOR),
    );

    expect([error, snapshot()]).toEqual([
      { status: 409, code: 'transfer_conflict' },
      before,
    ]);
  });

  it('Copy_MatchAppearedSincePreview_RejectsWithConflict', () => {
    const preview = body(MILK);
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3);
    const before = snapshot();

    const error = thrown(() =>
      service.transfer(H1, SOURCE_LIST, MILK, preview, ACTOR),
    );

    expect([error, snapshot()]).toEqual([
      { status: 409, code: 'transfer_conflict' },
      before,
    ]);
  });

  it('Move_MatchVanishedSincePreview_RejectsAndKeepsTheSource', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3);
    const preview = body(MILK, { action: 'move' });
    service.delete(H1, DEST_LIST, 'item-dest-milk', at(20));
    const before = snapshot();

    const error = thrown(() =>
      service.transfer(H1, SOURCE_LIST, MILK, preview, ACTOR),
    );

    expect([error.code, snapshot(), row(MILK)!.deletedAt]).toEqual([
      'transfer_conflict',
      before,
      null,
    ]);
  });

  it('Copy_MatchRevisionChangedSincePreview_RejectsWithConflict', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3, { crossedOff: true });
    const preview = body(MILK);
    service.mutate(H1, DEST_LIST, 'item-dest-milk', {
      mutationId: 'm-2',
      baseItemRevision: 1,
      changes: { crossedOff: false },
    });
    const before = snapshot();

    const error = thrown(() =>
      service.transfer(H1, SOURCE_LIST, MILK, preview, ACTOR),
    );

    expect([error.code, snapshot()]).toEqual(['transfer_conflict', before]);
  });

  it('Copy_MatchIsAnotherItemThanPreviewed_RejectsWithConflict', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3);
    const preview = body(MILK, {
      destinationMatch: { itemId: 'item-someone-else', itemRevision: 1 },
    });

    const error = thrown(() =>
      service.transfer(H1, SOURCE_LIST, MILK, preview, ACTOR),
    );

    expect(error.code).toBe('transfer_conflict');
  });

  it('Move_SourceChangedBeforeARestoreOfACrossedOffMatch_LeavesVersionsJournalAndReceiptsUntouched', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3, { crossedOff: true });
    const preview = body(MILK, { action: 'move' });
    service.mutate(H1, SOURCE_LIST, MILK, {
      mutationId: 'm-1',
      baseItemRevision: 1,
      changes: { crossedOff: true },
    });
    const before = snapshot();
    batches.length = 0;
    published.length = 0;

    thrown(() => service.transfer(H1, SOURCE_LIST, MILK, preview, ACTOR));

    expect([snapshot(), published, batches]).toEqual([before, [], []]);
  });
});

describe('ItemService.transfer missing resources', () => {
  it.each([
    ['an unknown source item', 'item-unknown', SOURCE_LIST, DEST_LIST],
    ['a source item on another list', MILK, DEST_LIST, DEST_LIST],
    ['an unknown destination list', MILK, SOURCE_LIST, 'list-unknown'],
    ['a soft-deleted destination list', MILK, SOURCE_LIST, DELETED_LIST],
    ['a soft-deleted source list', MILK, DELETED_LIST, DEST_LIST],
  ])(
    'Move_%s_Returns404AndChangesNothing',
    (_label, sourceId, sourceList, destinationList) => {
      const before = snapshot();

      const error = thrown(() =>
        service.transfer(
          H1,
          sourceList,
          sourceId,
          body(MILK, { action: 'move', destinationListId: destinationList }),
          ACTOR,
        ),
      );

      expect([error.status, snapshot()]).toEqual([404, before]);
    },
  );

  it('Move_SourceAlreadyDeleted_Returns404AndLeavesItDeleted', () => {
    const preview = body(MILK, { action: 'move' });
    service.delete(H1, SOURCE_LIST, MILK, at(20));
    const before = snapshot();

    const error = thrown(() =>
      service.transfer(H1, SOURCE_LIST, MILK, preview, ACTOR),
    );

    expect([error.status, snapshot()]).toEqual([404, before]);
  });
});

describe('ItemService.transfer authorization', () => {
  it('Copy_DestinationListOfAnotherHousehold_Returns403AndChangesNothing', () => {
    const before = snapshot();

    const error = thrown(() =>
      transfer(MILK, { destinationListId: OTHER_LIST }),
    );

    expect([error.status, snapshot(), batches]).toEqual([403, before, []]);
  });

  it('Move_SourceListOfAnotherHousehold_Returns403AndChangesNothing', () => {
    const before = snapshot();

    const error = thrown(() =>
      service.transfer(
        H1,
        OTHER_LIST,
        FOREIGN,
        body(MILK, { action: 'move' }),
        ACTOR,
      ),
    );

    expect([error.status, snapshot()]).toEqual([403, before]);
  });

  it('Move_SourceItemOfAnotherHouseholdOnTheCallersList_Returns404AndRevealsNothing', () => {
    const before = snapshot();

    const error = thrown(() =>
      service.transfer(
        H1,
        SOURCE_LIST,
        FOREIGN,
        body(MILK, { action: 'move' }),
        ACTOR,
      ),
    );

    expect([error.status, snapshot()]).toEqual([404, before]);
  });

  it('Copy_DestinationItemIdTakenByAnotherHousehold_Returns404AndChangesNothing', () => {
    const before = snapshot();

    const error = thrown(() => transfer(MILK, { destinationItemId: FOREIGN }));

    expect([error.status, snapshot()]).toEqual([404, before]);
  });

  it('Move_AsAnotherHousehold_CannotTransferTheCallersItem', () => {
    const before = snapshot();

    const error = thrown(() =>
      service.transfer(H2, SOURCE_LIST, MILK, body(MILK), ACTOR),
    );

    expect([error.status, snapshot()]).toEqual([403, before]);
  });
});

describe('ItemService.transfer atomicity', () => {
  it('Move_DestinationCannotBeWritten_KeepsTheSourceAndAdvancesNothing', () => {
    const before = snapshot();

    thrown(() =>
      transfer(MILK, { action: 'move', destinationItemId: FOREIGN }),
    );

    expect([snapshot(), row(MILK)!.deletedAt, published]).toEqual([
      before,
      null,
      [],
    ]);
  });

  it('Move_SourceRemovalFailsAfterTheDestinationEffect_RollsBackTheDestination', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3, { crossedOff: true });
    const before = snapshot();
    published.length = 0;
    db.$client.exec(
      `CREATE TRIGGER fail_source_removal BEFORE UPDATE OF deleted_at ON list_item
       WHEN NEW.id = '${MILK}' AND NEW.deleted_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'source removal failed'); END`,
    );

    expect(() => transfer(MILK, { action: 'move' })).toThrow();

    expect([snapshot(), published, batches]).toEqual([before, [], []]);
  });

  it('Move_NewDestinationAndFailedSourceRemoval_LeavesNoDestinationItem', () => {
    db.$client.exec(
      `CREATE TRIGGER fail_source_removal BEFORE UPDATE OF deleted_at ON list_item
       WHEN NEW.id = '${MILK}' AND NEW.deleted_at IS NOT NULL
       BEGIN SELECT RAISE(ABORT, 'source removal failed'); END`,
    );

    expect(() => transfer(MILK, { action: 'move' })).toThrow();

    expect(row(DEST_NEW)).toBeUndefined();
  });
});

describe('ItemService.transfer idempotency', () => {
  it('Copy_RepeatedTransferId_ReplaysTheStoredOutcomeWithoutASecondEffect', () => {
    const first = transfer(MILK);
    const after = snapshot();
    published.length = 0;
    batches.length = 0;

    const second = transfer(MILK);

    expect([
      second.replayed,
      second.destination,
      second.destinationOutcome,
      snapshot(),
      published,
      batches,
    ]).toEqual([true, first.destination, 'created', after, [], []]);
  });

  it('Copy_ReplayWithAFreshProposedDestinationId_StillReturnsTheFirstDestination', () => {
    transfer(MILK);

    const replay = service.transfer(
      H1,
      SOURCE_LIST,
      MILK,
      { ...body(MILK), destinationItemId: 'item-another-id' },
      ACTOR,
    );

    expect([replay.destination.id, row('item-another-id')]).toEqual([
      DEST_NEW,
      undefined,
    ]);
  });

  it('Move_RepeatedTransferId_DeletesTheSourceAtMostOnce', () => {
    transfer(MILK, { action: 'move' });
    const removed = row(MILK)!;

    const replay = service.transfer(
      H1,
      SOURCE_LIST,
      MILK,
      body(MILK, { action: 'move' }),
      ACTOR,
    );

    expect([replay.replayed, row(MILK), replay.source.deletedAt]).toEqual([
      true,
      removed,
      new Date(NOW).toISOString(),
    ]);
  });

  it('Copy_ReplayAfterTheDestinationWasEditedLater_ReplaysInsteadOfConflicting', () => {
    const first = transfer(MILK);
    service.mutate(H1, DEST_LIST, DEST_NEW, {
      mutationId: 'm-9',
      baseItemRevision: 1,
      changes: { crossedOff: true },
    });
    const sentAgain = {
      ...body(MILK),
      destinationMatch: null,
    };

    const replay = service.transfer(H1, SOURCE_LIST, MILK, sentAgain, ACTOR);

    expect([replay.replayed, replay.destination.id]).toEqual([
      true,
      first.destination.id,
    ]);
  });

  it('Copy_ReplayOfAnUnchangedActiveMatch_ReportsUnchangedAndPublishesNothing', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3);
    transfer(MILK);
    published.length = 0;

    const replay = transfer(MILK);

    expect([replay.replayed, replay.destinationOutcome, published]).toEqual([
      true,
      'unchanged',
      [],
    ]);
  });

  it.each([
    ['another action', { action: 'move' as const }],
    ['another destination list', { destinationListId: 'list-source' }],
  ])(
    'Copy_TransferIdReusedWith%s_Returns409TransferIdReusedAndChangesNothing',
    (_label, override) => {
      transfer(MILK);
      const before = snapshot();

      const error = thrown(() =>
        service.transfer(
          H1,
          SOURCE_LIST,
          MILK,
          { ...body(MILK), ...override },
          ACTOR,
        ),
      );

      expect([error, snapshot()]).toEqual([
        { status: 409, code: 'transfer_id_reused' },
        before,
      ]);
    },
  );

  it('Copy_TransferIdReusedForAnotherSourceItem_Returns409TransferIdReused', () => {
    put(SOURCE_LIST, 'item-eggs', 'Eggs', 4);
    transfer(MILK);

    const error = thrown(() => transfer('item-eggs'));

    expect(error).toEqual({ status: 409, code: 'transfer_id_reused' });
  });

  it('Copy_SameTransferIdInAnotherHousehold_IsNotAReplay', () => {
    transfer(MILK);
    service.put(H2, OTHER_LIST, 'item-other-milk', {
      name: 'Milk',
      crossedOff: false,
      changedAt: at(5),
    });
    addList('list-other-dest', H2);

    const result = service.transfer(
      H2,
      OTHER_LIST,
      'item-other-milk',
      {
        ...body(MILK),
        destinationListId: 'list-other-dest',
        destinationItemId: 'item-other-new',
        destinationMatch: null,
        sourceItemRevision: 1,
      },
      ACTOR,
    );

    expect(result.replayed).toBe(false);
  });
});

describe('ItemService.transfer notifications', () => {
  it('Copy_NewDestination_NotifiesOneAdditionForTheActor', () => {
    transfer(MILK);

    expect(batches).toEqual([
      {
        householdId: H1,
        actorId: ACTOR,
        changes: [
          {
            listId: DEST_LIST,
            itemId: DEST_NEW,
            name: 'Milk',
            before: ABSENT,
            after: ACTIVE,
          },
        ],
      },
    ]);
  });

  it('Copy_CrossedOffMatch_NotifiesItsRestoreAsAnAddition', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3, { crossedOff: true });
    batches.length = 0;

    transfer(MILK);

    expect(batches[0]!.changes).toEqual([
      {
        listId: DEST_LIST,
        itemId: 'item-dest-milk',
        name: 'Milk',
        before: CROSSED_OFF,
        after: ACTIVE,
      },
    ]);
  });

  it('Move_NewDestination_NotifiesTheAdditionAndTheSourceDeletion', () => {
    transfer(MILK, { action: 'move' });

    expect(batches[0]!.changes).toEqual([
      {
        listId: DEST_LIST,
        itemId: DEST_NEW,
        name: 'Milk',
        before: ABSENT,
        after: ACTIVE,
      },
      {
        listId: SOURCE_LIST,
        itemId: MILK,
        name: 'Milk',
        before: ACTIVE,
        after: ABSENT,
      },
    ]);
  });

  it('Move_ActiveMatch_NotifiesOnlyTheSourceDeletion', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3);
    batches.length = 0;

    transfer(MILK, { action: 'move' });

    expect(batches[0]!.changes).toEqual([
      {
        listId: SOURCE_LIST,
        itemId: MILK,
        name: 'Milk',
        before: ACTIVE,
        after: ABSENT,
      },
    ]);
  });

  it('Copy_ActiveMatch_NotifiesNobody', () => {
    put(DEST_LIST, 'item-dest-milk', 'Milk', 3);
    batches.length = 0;

    transfer(MILK);

    expect(batches).toEqual([]);
  });

  it('Copy_Replay_NotifiesNobodyAgain', () => {
    transfer(MILK);
    batches.length = 0;

    transfer(MILK);

    expect(batches).toEqual([]);
  });

  it('Move_Rejected_NotifiesNobody', () => {
    thrown(() =>
      transfer(MILK, { action: 'move', destinationListId: OTHER_LIST }),
    );

    expect(batches).toEqual([]);
  });

  it('Copy_SinkThrows_StillCommitsTheTransfer', () => {
    const throwing = new ItemService(
      db,
      new HouseholdEventHub(),
      () => NOW,
      () => {
        throw new Error('sink down');
      },
    );

    const result = throwing.transfer(H1, SOURCE_LIST, MILK, body(MILK), ACTOR);

    expect(row(result.destination.id)).toBeDefined();
  });
});
