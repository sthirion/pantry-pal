import type {
  ItemTransferBody,
  ItemTransferDestinationOutcome,
  ItemTransferResponse,
  ListItem,
  ShoppingList,
} from '@pantry-pal/shared';

const AT = '2026-01-01T00:00:00.000Z';

export const listRow = (
  id: string,
  name: string,
  over: Partial<ShoppingList> = {},
): ShoppingList => ({
  id,
  name,
  favorite: false,
  color: null,
  version: 1,
  listRevision: 1,
  position: null,
  updatedAt: AT,
  deletedAt: null,
  ...over,
});

export const itemRow = (
  id: string,
  listId: string,
  name: string,
  over: Partial<ListItem> = {},
): ListItem => ({
  id,
  listId,
  name,
  crossedOffAt: null,
  favorite: false,
  version: 1,
  itemRevision: 1,
  position: null,
  updatedAt: AT,
  deletedAt: null,
  ...over,
});

/** The `200` body of an accepted transfer of `source` that leaves `destination` as given. */
export function acceptedTransfer(
  body: ItemTransferBody,
  source: ListItem,
  destination: ListItem,
  destinationOutcome: ItemTransferDestinationOutcome,
  replayed = false,
): ItemTransferResponse {
  return {
    transferId: body.transferId,
    action: body.action,
    source:
      body.action === 'move' && !replayed
        ? { ...source, deletedAt: AT, version: 9 }
        : source,
    destination,
    destinationOutcome,
    version: 9,
    replayed,
  };
}
