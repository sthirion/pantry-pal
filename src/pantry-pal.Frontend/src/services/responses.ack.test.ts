import { describe, expect, it } from 'vitest';
import { acceptedTransfer, itemRow, listRow } from '../test/transfers';
import { InvalidResponseError } from './invalidResponse';
import type { QueuedMutation } from './outbox.types';
import { parseAck } from './responses';

const AT = '2026-01-01T00:00:00.000Z';
const CODE = '4006381333931';

const milk = itemRow('milk', 'a', 'Milk');
const market = listRow('a', 'Market');

const putList: QueuedMutation = {
  id: 'm',
  kind: 'putList',
  listId: 'a',
  body: { name: 'Market', changedAt: AT },
};
const putItem: QueuedMutation = {
  id: 'm',
  kind: 'putItem',
  listId: 'a',
  itemId: 'milk',
  body: { name: 'Milk', crossedOff: false, changedAt: AT },
};
const deleteList: QueuedMutation = {
  id: 'm',
  kind: 'deleteList',
  listId: 'a',
  changedAt: AT,
};
const deleteItem: QueuedMutation = {
  id: 'm',
  kind: 'deleteItem',
  listId: 'a',
  itemId: 'milk',
  changedAt: AT,
};
const putBarcode: QueuedMutation = {
  id: 'm',
  kind: 'putBarcode',
  barcode: CODE,
  name: 'Milk',
  householdId: 'h1',
};
const moveList: QueuedMutation = {
  id: 'm',
  kind: 'moveList',
  listId: 'a',
  baseListRevision: 1,
  position: 'a5',
  movedAt: AT,
};
const moveItem: QueuedMutation = {
  id: 'm',
  kind: 'moveItem',
  listId: 'a',
  itemId: 'milk',
  baseItemRevision: 1,
  position: 'a5',
  movedAt: AT,
};
const updateList: QueuedMutation = {
  id: 'm',
  kind: 'updateList',
  listId: 'a',
  baseListRevision: 1,
  changes: { name: 'Renamed' },
};
const updateItem: QueuedMutation = {
  id: 'm',
  kind: 'updateItem',
  listId: 'a',
  itemId: 'milk',
  baseItemRevision: 1,
  changes: { name: 'Oat Milk' },
};
const transferItem = {
  id: 'm',
  kind: 'transferItem',
  listId: 'a',
  itemId: 'milk',
  localEffect: {
    sourceBefore: milk,
    destinationBefore: null,
    destinationAfter: itemRow('copy', 'b', 'Milk'),
  },
  body: {
    transferId: 'm',
    action: 'copy',
    destinationListId: 'b',
    destinationItemId: 'copy',
    sourceItemRevision: 1,
    destinationMatch: null,
  },
} satisfies QueuedMutation;

const listAck = { list: market, applied: true };
const itemAck = { item: milk, applied: true };
const staleList = { list: market, applied: false };
const staleItem = { item: milk, applied: false };
const pairingAck = {
  pairing: {
    barcode: CODE,
    name: 'Milk',
    version: 1,
    updatedAt: AT,
    deletedAt: null,
  },
  version: 1,
};
const moveOutcome = {
  moveRevision: 'm',
  version: 9,
  applied: true,
  appliedFields: ['position'],
  conflicts: [],
  replayed: false,
};
const itemMove = {
  ...moveOutcome,
  item: { ...milk, position: 'a5' },
  itemRevision: milk.itemRevision,
};
const itemEdit = {
  mutationId: 'm',
  item: itemRow('milk', 'a', 'Oat Milk', { itemRevision: 2 }),
  itemRevision: 2,
  version: 9,
  appliedFields: ['name'],
  conflicts: [],
  replayed: false,
};
const transfer = acceptedTransfer(
  transferItem.body as never,
  milk,
  itemRow('copy', 'b', 'Milk'),
  'created',
);

/** Each case changes exactly one thing in a body that is accepted as it is. */
const cases: [string, QueuedMutation, object, object][] = [
  [
    'putList: a wrong-typed list field',
    putList,
    listAck,
    { list: { ...market, name: 1 } },
  ],
  ['putList: a non-boolean applied', putList, listAck, { applied: 'yes' }],
  [
    'putItem: a wrong-typed item field',
    putItem,
    itemAck,
    { item: { ...milk, name: 1 } },
  ],
  ['putItem: a non-boolean applied', putItem, itemAck, { applied: 'yes' }],
  [
    'putItem: another item id',
    putItem,
    itemAck,
    { item: { ...milk, id: 'z' } },
  ],
  [
    'deleteList: a wrong-typed list field',
    deleteList,
    staleList,
    { list: { ...market, name: 1 } },
  ],
  [
    'deleteList: another id',
    deleteList,
    staleList,
    { list: { ...market, id: 'z' } },
  ],
  [
    'deleteItem: a wrong-typed item field',
    deleteItem,
    staleItem,
    { item: { ...milk, name: 1 } },
  ],
  [
    'deleteItem: another item id',
    deleteItem,
    staleItem,
    { item: { ...milk, id: 'z' } },
  ],
  [
    'deleteItem: another list id',
    deleteItem,
    staleItem,
    { item: { ...milk, listId: 'b' } },
  ],
  ['deleteItem: applied true', deleteItem, staleItem, { applied: true }],
  [
    'putBarcode: another barcode',
    putBarcode,
    pairingAck,
    { pairing: { ...pairingAck.pairing, barcode: '96385074' } },
  ],
  [
    'moveItem: another moveRevision',
    moveItem,
    itemMove,
    { moveRevision: 'other' },
  ],
  [
    'moveItem: another item id',
    moveItem,
    itemMove,
    { item: { ...itemMove.item, id: 'z' } },
  ],
  [
    'moveItem: another list id',
    moveItem,
    itemMove,
    { item: { ...itemMove.item, listId: 'b' } },
  ],
];

describe('parseAck', () => {
  it.each(cases)('rejects %s', (_case, mutation, body, change) => {
    expect(() => parseAck(mutation, body)).not.toThrow();

    expect(() => parseAck(mutation, { ...body, ...change })).toThrow(
      InvalidResponseError,
    );
  });

  it.each([
    putList,
    putItem,
    putBarcode,
    moveList,
    moveItem,
    updateList,
    updateItem,
    transferItem,
  ])('rejects an empty success for $kind', (mutation) => {
    expect(() => parseAck(mutation, undefined)).toThrow(InvalidResponseError);
  });

  const bare = <T extends object>(row: T) => ({ ...row, favorite: undefined });
  const stored = { favorite: false };

  it.each([
    [
      'deleteItem',
      deleteItem,
      { ...staleItem, item: bare(milk) },
      { item: stored },
    ],
    [
      'moveItem',
      moveItem,
      { ...itemMove, item: bare(itemMove.item) },
      { item: stored },
    ],
    [
      'updateItem',
      updateItem,
      { ...itemEdit, item: bare(itemEdit.item) },
      { item: stored },
    ],
    [
      'transferItem',
      transferItem,
      {
        ...transfer,
        source: bare(transfer.source),
        destination: bare(transfer.destination),
      },
      { source: stored, destination: stored },
    ],
  ])(
    'stores a missing favorite as false for %s',
    (_kind, mutation, body, expected) => {
      expect(parseAck(mutation, body)).toMatchObject(expected);
    },
  );
});
