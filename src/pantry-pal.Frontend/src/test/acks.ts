/** The documented success body of a queued change, built from the request that sent it. */
import type { ListItem, ShoppingList } from '@pantry-pal/shared';

const AT = '2026-01-01T00:00:00.000Z';

interface Init {
  method?: string;
  body?: unknown;
}

export const ackList = (
  id: string,
  over: Partial<ShoppingList> = {},
): ShoppingList => ({
  id,
  name: id,
  favorite: false,
  color: null,
  version: 1,
  listRevision: 1,
  updatedAt: AT,
  deletedAt: null,
  ...over,
});

export const ackItem = (
  id: string,
  listId: string,
  over: Partial<ListItem> = {},
): ListItem => ({
  id,
  listId,
  name: id,
  crossedOffAt: null,
  favorite: false,
  version: 1,
  itemRevision: 1,
  updatedAt: AT,
  deletedAt: null,
  ...over,
});

/** `undefined` (a `204`) for deletes and for requests this helper does not know. */
export function documentedAck(path: string, init?: Init): unknown {
  const body = (init?.body ?? {}) as Record<string, never>;
  const [route = ''] = path.split('?');
  const [, , resource, first, sub, second] = route
    .split('/')
    .map(decodeURIComponent);
  if (first === 'preserve-batch') {
    const { names } = body as unknown as { names: { id: string }[] };
    return { results: names.map(({ id }) => ({ id, status: 'added' })) };
  }
  if (init?.method !== 'PUT' || first === undefined) return undefined;
  if (resource === 'barcodes') {
    return {
      pairing: {
        barcode: first,
        name: body.name,
        version: 1,
        updatedAt: AT,
        deletedAt: null,
      },
      version: 1,
    };
  }
  if (resource !== 'lists') return undefined;
  const move = body.moveRevision !== undefined && {
    moveRevision: body.moveRevision,
    version: 1,
    applied: true,
    appliedFields: ['position'],
    conflicts: [],
    replayed: false,
  };
  if (sub === 'items' && second !== undefined) {
    if (move) {
      const itemRevision = body.baseItemRevision as number;
      return {
        ...move,
        item: ackItem(second, first, {
          itemRevision,
          position: body.position,
        }),
        itemRevision,
      };
    }
    return {
      item: ackItem(second, first, {
        name: body.name,
        crossedOffAt: body.crossedOff ? body.changedAt : null,
        favorite: body.favorite ?? false,
      }),
      applied: true,
    };
  }
  if (move) {
    const listRevision = body.baseListRevision as number;
    return {
      ...move,
      list: ackList(first, { listRevision, position: body.position }),
      listRevision,
    };
  }
  return {
    list: ackList(first, {
      name: body.name,
      favorite: body.favorite ?? false,
      color: body.color ?? null,
    }),
    applied: true,
  };
}
