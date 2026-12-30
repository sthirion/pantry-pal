/** Runtime validators of the success bodies the app reads. Unknown extra fields are accepted. */
import type {
  BarcodePairing,
  ListItem,
  NameInUseList,
  PreserveSuggestionsResponse,
  PutBarcodePairingResponse,
  ShoppingList,
  Suggestion,
  SuggestionsResponse,
  SyncResponse,
} from '@pantry-pal/shared';
import { expectNoContent, InvalidResponseError } from './invalidResponse';
import { isItemMutationResponse, isListItem } from './itemRecovery';
import { isListMutationResponse, isShoppingList } from './listRecovery';
import { isItemMoveResponse, isListMoveResponse } from './moveRecovery';
import type { QueuedMutation } from './outbox.types';
import { isItemTransferResponse } from './transferRecovery';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

function isCount(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

function isArrayOf<T>(
  value: unknown,
  guard: (entry: unknown) => entry is T,
): value is T[] {
  return Array.isArray(value) && value.every(guard);
}

/** Stores a missing `favorite` as `false`; the item has already passed `isListItem`. */
export function withFavorite(
  item: Omit<ListItem, 'favorite'> & { favorite?: boolean },
): ListItem {
  return { ...item, favorite: item.favorite ?? false };
}

function isPairing(value: unknown): value is BarcodePairing {
  return (
    isRecord(value) &&
    typeof value.barcode === 'string' &&
    typeof value.name === 'string' &&
    isCount(value.version) &&
    typeof value.updatedAt === 'string' &&
    (value.deletedAt === null || typeof value.deletedAt === 'string')
  );
}

export function isPairingResponse(
  value: unknown,
  barcode: string,
): value is PutBarcodePairingResponse {
  return (
    isRecord(value) &&
    isPairing(value.pairing) &&
    value.pairing.barcode === barcode &&
    isCount(value.version)
  );
}

export function parseSyncResponse(value: unknown): SyncResponse {
  if (
    !isRecord(value) ||
    !isCount(value.version) ||
    typeof value.full !== 'boolean' ||
    !isArrayOf<ShoppingList>(value.lists, isShoppingList) ||
    !isArrayOf(value.items, isListItem) ||
    !isArrayOf(value.barcodes, isPairing)
  ) {
    throw new InvalidResponseError();
  }
  return {
    version: value.version,
    full: value.full,
    lists: value.lists,
    items: value.items.map(withFavorite),
    barcodes: value.barcodes,
  };
}

function isSuggestion(value: unknown): value is Suggestion {
  return (
    isRecord(value) &&
    typeof value.name === 'string' &&
    isCount(value.useCount) &&
    typeof value.lastUsedAt === 'string'
  );
}

export function isSuggestionsResponse(
  value: unknown,
): value is SuggestionsResponse {
  return isRecord(value) && isArrayOf(value.suggestions, isSuggestion);
}

export function isRenameResponse(
  value: unknown,
): value is { suggestion: Suggestion } {
  return isRecord(value) && isSuggestion(value.suggestion);
}

/** The `details.lists` of a `409` saved-name body; `null` when it is not the documented list. */
export function readNameLists(value: unknown): NameInUseList[] | null {
  const isList = (entry: unknown): entry is NameInUseList =>
    isRecord(entry) &&
    typeof entry.id === 'string' &&
    typeof entry.name === 'string';
  return isArrayOf(value, isList)
    ? value.map(({ id, name }) => ({ id, name }))
    : null;
}

/** True when every name of the batch, and no other, has an accepted status. */
export function isPreserveResponse(
  value: unknown,
  batch: readonly { id: string }[],
): value is PreserveSuggestionsResponse {
  if (!isRecord(value) || !Array.isArray(value.results)) return false;
  const results: unknown[] = value.results;
  if (results.length !== batch.length || !results.every(isRecord)) return false;
  const statuses = new Map(results.map(({ id, status }) => [id, status]));
  return (
    statuses.size === batch.length &&
    batch.every(
      ({ id }) =>
        statuses.get(id) === 'added' || statuses.get(id) === 'existing',
    )
  );
}

/** A `putList`/`putItem` answer names the requested row, or says which requested row it was merged from. */
function answers(
  id: string,
  mergedFromId: unknown,
  requestedId: string,
): boolean {
  return mergedFromId === undefined
    ? id === requestedId
    : mergedFromId === requestedId;
}

/**
 * The validated acknowledgement of a queued change, ready to settle; `undefined` for an empty success.
 * Throws `InvalidResponseError` for anything that does not answer `mutation`.
 */
export function parseAck(mutation: QueuedMutation, value: unknown): unknown {
  const invalid = new InvalidResponseError();
  const body = isRecord(value) ? value : {};
  switch (mutation.kind) {
    case 'putBarcode':
      if (!isPairingResponse(value, mutation.barcode)) throw invalid;
      return value;
    case 'putList': {
      const { list, applied, mergedFromId } = body;
      if (
        !isShoppingList(list) ||
        typeof applied !== 'boolean' ||
        !answers(list.id, mergedFromId, mutation.listId)
      ) {
        throw invalid;
      }
      return value;
    }
    case 'putItem': {
      const { item, applied, mergedFromId } = body;
      if (
        !isListItem(item) ||
        typeof applied !== 'boolean' ||
        item.listId !== mutation.listId ||
        !answers(item.id, mergedFromId, mutation.itemId)
      ) {
        throw invalid;
      }
      return { ...body, item: withFavorite(item) };
    }
    case 'deleteList': {
      if (value === undefined) return undefined;
      const { list, applied } = body;
      if (
        !isShoppingList(list) ||
        applied !== false ||
        list.id !== mutation.listId
      ) {
        throw invalid;
      }
      return value;
    }
    case 'deleteItem': {
      if (value === undefined) return undefined;
      const { item, applied } = body;
      if (
        !isListItem(item) ||
        applied !== false ||
        item.id !== mutation.itemId ||
        item.listId !== mutation.listId
      ) {
        throw invalid;
      }
      return { ...body, item: withFavorite(item) };
    }
    case 'deleteItems':
      expectNoContent(value);
      return undefined;
    case 'moveList':
      if (!isListMoveResponse(value, mutation)) throw invalid;
      return value;
    case 'moveItem':
      if (!isItemMoveResponse(value, mutation)) throw invalid;
      return { ...value, item: withFavorite(value.item) };
    case 'updateList':
      if (!isListMutationResponse(value, mutation)) throw invalid;
      return value;
    case 'updateItem':
      if (!isItemMutationResponse(value, mutation)) throw invalid;
      return { ...value, item: withFavorite(value.item) };
    case 'transferItem':
      if (!isItemTransferResponse(value, mutation)) throw invalid;
      return {
        ...value,
        source: withFavorite(value.source),
        destination: withFavorite(value.destination),
      };
  }
}
