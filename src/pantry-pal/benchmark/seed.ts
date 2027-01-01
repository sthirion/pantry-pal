import { eq } from 'drizzle-orm';
import { nameKey, positionKeys } from '@pantry-pal/shared';
import type { AppDatabase, AppTransaction } from '../src/db/database.js';
import {
  account,
  changeCounter,
  household,
  householdMember,
  itemSuggestion,
  listItem,
  shoppingList,
  user,
} from '../src/db/schema.js';
import {
  DATASET,
  LARGEST_ITEMS,
  deterministicId,
  itemNames,
  listNames,
} from './dataset.js';
import type { HouseholdKey } from './dataset.js';

const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

export interface SeededList {
  id: string;
  name: string;
  liveItems: number;
  activeItems: number;
}

export interface SeededHousehold {
  householdId: string;
  email: string;
  /** In display order; the first one is the largest. */
  lists: SeededList[];
  largestListId: string;
  /** The queue a device builds while offline, applied to the largest list. */
  offlineChanges: {
    adds: string[];
    crossOffs: { id: string; name: string }[];
  };
}

export interface Fixture {
  households: Record<HouseholdKey, SeededHousehold>;
  /** `since` value after which exactly the changed items of each household were written. */
  syncCursor: number;
}

export interface SeedOptions {
  /** Every timestamp is relative to this, which keeps tombstones inside the retention period. */
  now: number;
  /** Credential hash shared by the two synthetic users. */
  passwordHash: string;
}

type ItemInsert = typeof listItem.$inferInsert;

interface SeedState {
  version: number;
}

function insertAccount(
  tx: AppTransaction,
  key: HouseholdKey,
  householdId: string,
  options: SeedOptions,
): string {
  const userId = deterministicId(`${key}:user`);
  const email = `benchmark-${key}@example.test`;
  const createdAt = new Date(options.now);
  tx.insert(household)
    .values({
      id: householdId,
      name: `Benchmark household ${key.toUpperCase()}`,
      createdAt: options.now,
    })
    .run();
  tx.insert(user)
    .values({
      id: userId,
      name: `Benchmark ${key.toUpperCase()}`,
      email,
      createdAt,
      updatedAt: createdAt,
    })
    .run();
  tx.insert(account)
    .values({
      id: deterministicId(`${key}:account`),
      accountId: userId,
      providerId: 'credential',
      userId,
      password: options.passwordHash,
      createdAt,
      updatedAt: createdAt,
    })
    .run();
  tx.insert(householdMember)
    .values({ householdId, userId, role: 'owner', createdAt: options.now })
    .run();
  return email;
}

function seedHousehold(
  tx: AppTransaction,
  key: HouseholdKey,
  state: SeedState,
  options: SeedOptions,
): SeededHousehold {
  const { now } = options;
  const householdId = deterministicId(`${key}:household`);
  const email = insertAccount(tx, key, householdId, options);
  const names = itemNames(key);

  names.forEach((name, index) => {
    tx.insert(itemSuggestion)
      .values({
        householdId,
        nameKey: nameKey(name),
        name,
        useCount: 1 + (index % 5),
        lastUsedAt: now - index * MINUTE_MS,
      })
      .run();
  });

  const listPositions = positionKeys(DATASET.lists);
  const lists: SeededList[] = listNames(key).map((name, index) => ({
    id: deterministicId(`${key}:list:${index}`),
    name,
    liveItems: 0,
    activeItems: 0,
  }));
  lists.forEach((list, index) => {
    tx.insert(shoppingList)
      .values({
        id: list.id,
        householdId,
        name: list.name,
        nameKey: nameKey(list.name),
        version: ++state.version,
        createdAt: now - DAY_MS,
        updatedAt: now - DAY_MS,
        position: listPositions[index]!,
      })
      .run();
  });

  const itemRow = (
    label: string,
    list: SeededList,
    name: string,
    extra: Partial<ItemInsert>,
  ): ItemInsert => ({
    id: deterministicId(`${key}:item:${label}`),
    householdId,
    listId: list.id,
    name,
    nameKey: nameKey(name),
    version: ++state.version,
    createdAt: now - DAY_MS,
    updatedAt: now - DAY_MS,
    ...extra,
  });

  const rows: ItemInsert[] = [];
  const largest = lists[0]!;
  const favoritePositions = positionKeys(DATASET.largestFavorites);
  const plainPositions = positionKeys(
    DATASET.largestActive - DATASET.largestFavorites,
  );
  for (let index = 0; index < LARGEST_ITEMS; index += 1) {
    const active = index < DATASET.largestActive;
    const favorite = index < DATASET.largestFavorites;
    rows.push(
      itemRow(`largest:${index}`, largest, names[index]!, {
        crossedOffAt: active ? null : now - index * MINUTE_MS,
        favorite,
        favoriteIntentAt: favorite ? now - DAY_MS : null,
        position: !active
          ? null
          : favorite
            ? favoritePositions[index]!
            : plainPositions[index - DATASET.largestFavorites]!,
      }),
    );
  }

  const others = lists.slice(1);
  const perList = Math.floor(DATASET.otherListItems / others.length);
  const remainder = DATASET.otherListItems % others.length;
  let nameIndex = LARGEST_ITEMS;
  others.forEach((list, listIndex) => {
    const count = perList + (listIndex < remainder ? 1 : 0);
    const positions = positionKeys(count);
    for (let index = 0; index < count; index += 1) {
      const crossedOff = index % 5 === 4;
      rows.push(
        itemRow(
          `other:${listIndex}:${index}`,
          list,
          names[nameIndex++ % names.length]!,
          {
            crossedOffAt: crossedOff ? now - index * MINUTE_MS : null,
            position: crossedOff ? null : positions[index]!,
          },
        ),
      );
    }
  });

  for (const row of rows) {
    const list = lists.find((candidate) => candidate.id === row.listId)!;
    list.liveItems += 1;
    if (row.crossedOffAt === null) list.activeItems += 1;
  }

  for (let index = 0; index < DATASET.deletedItems; index += 1) {
    const list = lists[index % lists.length]!;
    const deletedAt = now - DAY_MS - index * MINUTE_MS;
    rows.push(
      itemRow(`deleted:${index}`, list, names[(index * 3) % names.length]!, {
        deletedAt,
        updatedAt: deletedAt,
      }),
    );
  }
  for (const row of rows) tx.insert(listItem).values(row).run();

  const onLargest = new Set(names.slice(0, LARGEST_ITEMS));
  return {
    householdId,
    email,
    lists,
    largestListId: largest.id,
    offlineChanges: {
      adds: names
        .filter((name) => !onLargest.has(name))
        .slice(0, DATASET.offlineAdds),
      crossOffs: rows
        .slice(
          DATASET.largestFavorites,
          DATASET.largestFavorites + DATASET.offlineCrossOffs,
        )
        .map((row) => ({ id: row.id, name: row.name })),
    },
  };
}

/** Writes a new version to the first live items of every list, leaving their state as it was. */
function changeItems(
  tx: AppTransaction,
  key: HouseholdKey,
  state: SeedState,
  now: number,
): void {
  const perList = DATASET.changedItems / DATASET.lists;
  for (let list = 0; list < DATASET.lists; list += 1) {
    for (let index = 0; index < perList; index += 1) {
      const label = list === 0 ? `largest` : `other:${list - 1}`;
      tx.update(listItem)
        .set({ version: ++state.version, updatedAt: now, itemRevision: 2 })
        .where(
          eq(listItem.id, deterministicId(`${key}:item:${label}:${index}`)),
        )
        .run();
    }
  }
}

/** Seeds households A and B into a migrated, empty database. */
export function seedFixture(db: AppDatabase, options: SeedOptions): Fixture {
  return db.transaction((tx) => {
    const state: SeedState = { version: 0 };
    const households = {
      a: seedHousehold(tx, 'a', state, options),
      b: seedHousehold(tx, 'b', state, options),
    };
    const syncCursor = state.version;
    changeItems(tx, 'a', state, options.now);
    changeItems(tx, 'b', state, options.now);
    tx.update(changeCounter).set({ value: state.version }).run();
    return { households, syncCursor };
  });
}
