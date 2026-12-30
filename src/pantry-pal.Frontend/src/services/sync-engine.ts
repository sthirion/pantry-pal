import type { Table } from 'dexie';
import type {
  ItemMutationResponse,
  ItemTransferResponse,
  ListItem,
  ListMutationResponse,
  PutBarcodePairingResponse,
  ShoppingList,
  SyncResponse,
} from '@pantry-pal/shared';
import { MAX_PRESERVE_NAMES, nameKey } from '@pantry-pal/shared';
import { ApiError, apiRequest } from './apiClient';
import { reportServerReachable } from './connectivity';
import {
  clearUserStores,
  db,
  getMeta,
  markResync,
  requestPersistentStorage,
  setMeta,
} from './db';
import { InvalidResponseError } from './invalidResponse';
import { lacksFavoriteTime, parseRejection } from './itemRecovery';
import {
  blockListUpdate,
  mergePendingFields,
  parseListRejection,
  putServerList,
  settleListUpdate,
} from './listRecovery';
import {
  backoffDelayMs,
  cancelClearBatches,
  classifyStatus,
  type FailureAction,
  nextSendable,
  pendingBarcodes,
  pendingListFields,
  pendingTargets,
  rebaseNextUnsentEdit,
  remapPendingIds,
  removeEntry,
} from './outbox';
import { isPreserveResponse, parseAck, parseSyncResponse } from './responses';
import { refreshSuggestions } from './suggestions';
import {
  type BlockedState,
  listFieldKey,
  type OutboxEntry,
  type QueuedMutation,
  type PutBarcodeMutation,
  type TransferItemMutation,
  type UpdateItemMutation,
  type UpdateListMutation,
} from './outbox.types';
import {
  blockTransfer,
  parseTransferRejection,
  settleTransfer,
} from './transferRecovery';
import {
  clearAuthRequired,
  clearSourceFailure,
  clearSyncFailure,
  clearUnreadable,
  clearUnreadableAck,
  clearUnreadableNames,
  clearUnreadablePull,
  reportDropped,
  reportSourceFailure,
  reportSyncFailure,
  reportUnreadableAck,
  reportUnreadableNames,
  reportUnreadablePull,
  requireAuth,
} from './syncNotices';

interface WriteResponse {
  list?: ShoppingList;
  item?: ListItem;
  applied?: boolean;
  mergedFromId?: string;
}

type SendOutcome =
  | 'sent'
  | 'blocked'
  | 'blocked-list'
  | 'blocked-transfer'
  | 'blocked-create'
  | 'missing-create'
  | 'gone'
  | 'stale'
  | 'rejected-pairing'
  | 'unreadable'
  | FailureAction;

interface SendResult {
  outcome: SendOutcome;
  response?:
    | WriteResponse
    | ItemMutationResponse
    | ListMutationResponse
    | ItemTransferResponse
    | PutBarcodePairingResponse;
  rejection?: ReturnType<typeof parseRejection>;
  listRejection?: ReturnType<typeof parseListRejection>;
  transferBlock?: BlockedState;
  /** HTTP status of a rejected pairing or a dropped change. */
  status?: number;
}

export interface SyncEngineDeps {
  request: <T>(
    path: string,
    init?: {
      method?: string;
      body?: unknown;
      headers?: Record<string, string>;
    },
  ) => Promise<T>;
  sleep: (ms: number) => Promise<void>;
  /** Non-blocking error report (a dropped change, with the HTTP status). */
  onError: (status: number) => void;
  /** Called on `401`: sending is paused and the user must sign in. */
  onAuthRequired: () => void;
  /** Returns `null` when server-sent events are unavailable. */
  createEventSource: (url: string) => EventSource | null;
}

const defaultDeps: SyncEngineDeps = {
  request: apiRequest,
  sleep: (ms) => new Promise((resolve) => setTimeout(resolve, ms)),
  onError: () => undefined,
  onAuthRequired: () => undefined,
  createEventSource: (url) =>
    typeof EventSource === 'undefined' ? null : new EventSource(url),
};

const enc = encodeURIComponent;

function toRequest(m: QueuedMutation): {
  path: string;
  init: { method: string; body?: unknown; headers?: Record<string, string> };
} {
  switch (m.kind) {
    case 'putBarcode':
      return {
        path: `/api/barcodes/${enc(m.barcode)}`,
        init: {
          method: 'PUT',
          body: { name: m.name },
          headers: { 'X-Pantry-Household': m.householdId },
        },
      };
    case 'putList':
      return {
        path: `/api/lists/${enc(m.listId)}`,
        init: { method: 'PUT', body: m.body },
      };
    case 'deleteList':
      return {
        path: `/api/lists/${enc(m.listId)}?changedAt=${enc(m.changedAt)}`,
        init: { method: 'DELETE' },
      };
    case 'updateList':
      return {
        path: `/api/lists/${enc(m.listId)}`,
        init: {
          method: 'PUT',
          body: {
            mutationId: m.id,
            baseListRevision: m.baseListRevision,
            changes: m.changes,
          },
        },
      };
    case 'putItem':
      return {
        path: `/api/lists/${enc(m.listId)}/items/${enc(m.itemId)}`,
        init: { method: 'PUT', body: m.body },
      };
    case 'updateItem':
      return {
        path: `/api/lists/${enc(m.listId)}/items/${enc(m.itemId)}`,
        init: {
          method: 'PUT',
          body: {
            mutationId: m.id,
            baseItemRevision: m.baseItemRevision,
            changes: m.changes,
            ...(m.changes.favorite !== undefined &&
              m.favoriteChangedAt !== undefined && {
                favoriteChangedAt: m.favoriteChangedAt,
              }),
          },
        },
      };
    case 'deleteItem':
      return {
        path: `/api/lists/${enc(m.listId)}/items/${enc(m.itemId)}?changedAt=${enc(m.changedAt)}`,
        init: { method: 'DELETE' },
      };
    case 'moveList':
      return {
        path: `/api/lists/${enc(m.listId)}`,
        init: {
          method: 'PUT',
          body: {
            moveRevision: m.id,
            baseListRevision: m.baseListRevision,
            position: m.position,
            movedAt: m.movedAt,
          },
        },
      };
    case 'moveItem':
      return {
        path: `/api/lists/${enc(m.listId)}/items/${enc(m.itemId)}`,
        init: {
          method: 'PUT',
          body: {
            moveRevision: m.id,
            baseItemRevision: m.baseItemRevision,
            position: m.position,
            movedAt: m.movedAt,
          },
        },
      };
    case 'deleteItems':
      return {
        path: `/api/lists/${enc(m.listId)}/items/delete-batch`,
        init: { method: 'POST', body: m.body },
      };
    case 'transferItem':
      return {
        path: `/api/lists/${enc(m.listId)}/items/${enc(m.itemId)}/transfer`,
        init: { method: 'POST', body: m.body },
      };
  }
}

/** Replaces a merged-away local id with the server's id in rows and pending changes. */
async function remapLocalId(
  kind: 'list' | 'item',
  oldId: string,
  newId: string,
): Promise<void> {
  await db.transaction(
    'rw',
    [db.lists, db.items, db.outbox, db.listConflicts],
    async () => {
      // Re-key the local row (keeping any optimistic state) rather than dropping it.
      if (kind === 'list') {
        const row = await db.lists.get(oldId);
        await db.lists.delete(oldId);
        if (row) await db.lists.put({ ...row, id: newId });
        await db.items.where('listId').equals(oldId).modify({ listId: newId });
        const reviews = await db.listConflicts
          .where('listId')
          .equals(oldId)
          .toArray();
        for (const record of reviews) {
          await db.listConflicts.delete(record.key);
          await db.listConflicts.put({
            ...record,
            key: listFieldKey(newId, record.field),
            listId: newId,
          });
        }
      } else {
        const row = await db.items.get(oldId);
        await db.items.delete(oldId);
        if (row) await db.items.put({ ...row, id: newId });
      }
      await remapPendingIds(oldId, newId);
    },
  );
}

/** Takes a rejected change back in one transaction with the resync marker, so the undo survives a failed pull. */
async function withResync(
  tables: Table[],
  writes: () => Promise<unknown>,
): Promise<void> {
  await db.transaction('rw', [...tables, db.meta], async () => {
    await writes();
    await markResync();
  });
}

export class SyncEngine {
  private flushing = false;
  private flushRequested = false;
  private preserving = false;
  private preservationRequested = false;
  private pulling = false;
  private pullAgain = false;
  private paused = false;
  private sessionHouseholdId: string | undefined;
  private sessionGeneration = 0;
  private started = false;
  private stopRequested = false;
  private cleanups: Array<() => void> = [];
  private readonly wakers = new Set<() => void>();
  private readonly deps: SyncEngineDeps;

  constructor(deps: Partial<SyncEngineDeps> = {}) {
    this.deps = { ...defaultDeps, ...deps };
  }

  get isPaused(): boolean {
    return this.paused;
  }

  /** Starts listening for start-up, online, focus, and SSE triggers. */
  start(): void {
    if (this.started) return;
    this.started = true;
    this.stopRequested = false;

    const onTrigger = () => void this.sync().catch(reportSyncFailure);
    window.addEventListener('online', onTrigger);
    window.addEventListener('focus', onTrigger);
    this.cleanups.push(
      () => window.removeEventListener('online', onTrigger),
      () => window.removeEventListener('focus', onTrigger),
    );

    const source = this.deps.createEventSource('/api/events');
    // EventSource reconnects on its own; every (re)open pulls to catch up.
    if (source) {
      source.onopen = () => {
        reportServerReachable(true);
        onTrigger();
      };
      source.onerror = () => reportServerReachable(false);
      source.addEventListener('changed', (event) => {
        void this.onChanged((event as MessageEvent<string>).data);
      });
      this.cleanups.push(() => {
        source.onopen = null;
        source.onerror = null;
        source.close();
      });
    }

    void this.sync().catch(reportSyncFailure);
  }

  stop(): void {
    this.started = false;
    this.stopRequested = true;
    this.sessionGeneration += 1;
    this.sessionHouseholdId = undefined;
    this.cleanups.forEach((cleanup) => cleanup());
    this.cleanups = [];
    clearUnreadable();
  }

  /** The member's "try again": ends any running backoff wait, so a held-back request is resent at once. */
  async retry(): Promise<void> {
    this.wakers.forEach((wake) => wake());
    await this.sync();
  }

  private async backoff(attempt: number): Promise<void> {
    let wake: () => void = () => undefined;
    const woken = new Promise<void>((resolve) => {
      wake = resolve;
    });
    this.wakers.add(wake);
    try {
      await Promise.race([this.deps.sleep(backoffDelayMs(attempt)), woken]);
    } finally {
      this.wakers.delete(wake);
    }
  }

  /** Flushes the outbox first (so local changes land), then pulls. */
  async sync(): Promise<void> {
    await this.flush();
    await this.pull();
  }

  private async onChanged(data: string): Promise<void> {
    // The server sends the bare write version as the event data (e.g. `42`).
    if (!/^\d+$/.test(data)) return;
    const version = Number(data);
    const cursor = (await getMeta<number>('cursor')) ?? 0;
    if (version > cursor) await this.pull();
  }

  /**
   * Called after sign-in. The same user resumes the queue; a different user
   * has all local data (including the outbox) cleared first.
   */
  async resume(user: { userId: string; householdId: string }): Promise<void> {
    this.sessionGeneration += 1;
    this.sessionHouseholdId = undefined;
    const storedUser = await getMeta<string>('userId');
    if (storedUser !== undefined && storedUser !== user.userId) {
      await clearUserStores();
      clearUnreadable();
    }
    await db.transaction(
      'rw',
      [db.meta, db.outbox, db.preservedNames],
      async () => {
        await setMeta('userId', user.userId);
        await setMeta('householdId', user.householdId);
        const deferred = await db.preservedNames
          .where('[householdId+state]')
          .equals([user.householdId, 'awaiting-create'])
          .toArray();
        const entries = await db.outbox.toArray();
        for (const record of deferred) {
          if (!record.createMutation) {
            throw new Error(
              'Pending item create is missing its original mutation.',
            );
          }
          if (!entries.some(({ mutation }) => mutation.id === record.id)) {
            await db.outbox.add({
              mutation: record.createMutation,
            } as OutboxEntry);
          }
          await db.preservedNames.delete(record.id);
        }
      },
    );
    await requestPersistentStorage();
    this.sessionHouseholdId = user.householdId;
    this.paused = false;
    clearAuthRequired();
    await this.sync();
  }

  /** Sends queued changes one at a time, oldest first. Only one flush runs at once. */
  async flush(): Promise<void> {
    try {
      await Promise.all([this.flushMutations(), this.flushPreservedNames()]);
      await this.flushPreservedNames();
      if (!this.flushing && !this.preserving) clearSyncFailure();
    } catch (error) {
      reportSyncFailure();
      throw error;
    }
  }

  private async flushMutations(): Promise<void> {
    if (this.flushing) {
      this.flushRequested = true;
      return;
    }
    if (this.paused) return;
    this.flushing = true;
    this.flushRequested = false;
    let attempt = 0;
    let renamed = false;
    try {
      while (!this.paused) {
        const entry = await nextSendable();
        if (!entry) return;
        const householdId = this.sessionHouseholdId;
        const generation = this.sessionGeneration;
        const {
          outcome,
          response,
          rejection,
          listRejection,
          transferBlock,
          status,
        } = await this.send(entry.mutation, generation);
        if (this.sessionGeneration !== generation || this.stopRequested) {
          return;
        }
        // Any answer the app could read ends this entry's alert; a network or `401` failure does not.
        if (!['unreadable', 'retry', 'auth', 'stale'].includes(outcome)) {
          clearUnreadableAck(entry.mutation.id);
        }
        if (outcome === 'sent') {
          attempt = 0;
          if (entry.mutation.kind === 'updateItem') {
            await this.settleUpdate(
              entry,
              entry.mutation,
              response as ItemMutationResponse,
            );
            // The server renames the saved name household-wide; refresh the cached names after the loop.
            if (entry.mutation.changes.name !== undefined) renamed = true;
          } else if (entry.mutation.kind === 'updateList') {
            await settleListUpdate(
              entry,
              entry.mutation,
              response as ListMutationResponse,
            );
          } else if (entry.mutation.kind === 'transferItem') {
            const replayed = await settleTransfer(
              entry,
              entry.mutation,
              response as ItemTransferResponse,
            );
            if (replayed) await this.pull();
          } else if (entry.mutation.kind === 'putBarcode') {
            await this.settlePairing(
              entry,
              response as PutBarcodePairingResponse,
            );
          } else {
            await this.settleWrite(
              entry.seq,
              entry.mutation,
              response as WriteResponse | undefined,
            );
          }
        } else if (outcome === 'rejected-pairing' && status !== undefined) {
          // Never retried: the local pairing is reverted and the member is told, while other entries carry on.
          attempt = 0;
          await this.rejectPairing(entry, status);
        } else if (outcome === 'gone') {
          // The list was deleted or never existed: deletion wins and nothing is kept for review.
          attempt = 0;
          await withResync([db.outbox], () => removeEntry(entry.seq));
          await this.pull();
        } else if (outcome === 'blocked-list' && listRejection) {
          attempt = 0;
          const block = () =>
            blockListUpdate(
              entry,
              entry.mutation as UpdateListMutation,
              listRejection,
            );
          if (listRejection.list) {
            await block();
          } else {
            await withResync([db.lists, db.outbox, db.listConflicts], block);
            await this.pull();
          }
        } else if (outcome === 'blocked-transfer' && transferBlock) {
          // Nothing was applied; the operation waits for review and a fresh snapshot shows what changed.
          attempt = 0;
          await withResync([db.items, db.outbox], () =>
            blockTransfer(entry, transferBlock),
          );
          await this.pull();
        } else if (outcome === 'missing-create') {
          const mutation = entry.mutation;
          if (!householdId || mutation.kind !== 'putItem') return;
          await db.transaction(
            'rw',
            [db.lists, db.items, db.outbox, db.preservedNames, db.meta],
            async () => {
              if (this.sessionGeneration !== generation) return;
              const entries = await db.outbox.orderBy('seq').toArray();
              const queued = entries.filter(
                ({ mutation: pending }) =>
                  pending.kind === 'putItem' &&
                  pending.listId === mutation.listId &&
                  pending.itemId === mutation.itemId,
              );
              const latest = queued.at(-1)?.mutation;
              if (!latest || latest.kind !== 'putItem') return;
              const item = await db.items.get(mutation.itemId);
              const existing = await db.preservedNames.get(latest.id);
              const locallyDeleted = entries.some(
                ({ mutation: pending }) =>
                  pending.kind === 'deleteList' &&
                  pending.listId === mutation.listId,
              );
              if (
                !item?.deletedAt &&
                !locallyDeleted &&
                (!existing || existing.source === 'unsynced-item')
              ) {
                await db.preservedNames.put({
                  id: latest.id,
                  householdId,
                  name: item?.name ?? latest.body.name,
                  source: 'item-not-added',
                  state: 'pending',
                  createdAt: new Date().toISOString(),
                });
              }
              if (item && !item.deletedAt) {
                await db.items.delete(item.id);
              }
              await db.outbox.bulkDelete(queued.map(({ seq }) => seq));
              await markResync();
            },
          );
          attempt = 0;
          if (this.sessionGeneration !== generation) return;
          await this.flushPreservedNames();
          await this.pull();
        } else if (outcome === 'retry' || outcome === 'unreadable') {
          if (outcome === 'unreadable') reportUnreadableAck(entry.mutation.id);
          await this.backoff(attempt);
          if (this.stopRequested) return;
          attempt += 1;
        } else if (outcome === 'blocked' && rejection) {
          attempt = 0;
          await this.blockUpdate(entry, rejection);
        } else if (outcome === 'blocked-create') {
          attempt = 0;
          await db.outbox.update(entry.seq, {
            blocked: { reason: 'rejected', status: 403 },
          });
        } else if (outcome === 'drop') {
          attempt = 0;
          await withResync([db.outbox, db.items], async () => {
            await removeEntry(entry.seq);
            // A rejected clear batch stops the rest of that clear; its items show again and can be cleared again.
            if (entry.mutation.kind === 'deleteItems') {
              await cancelClearBatches(entry.mutation);
            }
          });
          // Only now is the change really gone: a failed undo keeps it queued.
          if (status !== undefined) this.deps.onError(status);
          await this.pull();
        } else {
          return; // auth: paused
        }
      }
    } finally {
      this.flushing = false;
      if (renamed) {
        // The refresh is best effort: a failure must not undo the settled rename; the next pull retries it.
        await refreshSuggestions().catch(() => undefined);
      }
      if (this.flushRequested) await this.flushMutations();
    }
  }

  private async flushPreservedNames(): Promise<void> {
    if (this.preserving) {
      this.preservationRequested = true;
      return;
    }
    if (this.paused || !this.sessionHouseholdId) return;
    this.preserving = true;
    this.preservationRequested = false;
    const householdId = this.sessionHouseholdId;
    const generation = this.sessionGeneration;
    let attempt = 0;
    try {
      while (!this.paused && this.sessionHouseholdId === householdId) {
        const batch = await db.preservedNames
          .where('[householdId+state]')
          .equals([householdId, 'pending'])
          .limit(MAX_PRESERVE_NAMES)
          .toArray();
        if (batch.length === 0) return;
        const ids = batch.map(({ id }) => id);
        try {
          const response = await this.deps.request<unknown>(
            '/api/suggestions/preserve-batch',
            {
              method: 'POST',
              headers: { 'X-Pantry-Household': householdId },
              body: { names: batch.map(({ id, name }) => ({ id, name })) },
            },
          );
          if (this.sessionGeneration !== generation) return;
          if (!isPreserveResponse(response, batch)) {
            throw new InvalidResponseError();
          }
          clearUnreadableNames(ids);
        } catch (error) {
          if (this.sessionGeneration !== generation) return;
          if (error instanceof ApiError && error.status === 401) {
            this.paused = true;
            this.deps.onAuthRequired();
            return;
          }
          if (
            error instanceof ApiError &&
            error.status >= 400 &&
            error.status < 500 &&
            error.status !== 408 &&
            error.status !== 429
          ) {
            await db.transaction('rw', db.preservedNames, async () => {
              for (const sent of batch) {
                const current = await db.preservedNames.get(sent.id);
                if (
                  current?.state === 'pending' &&
                  current.name === sent.name
                ) {
                  await db.preservedNames.update(sent.id, {
                    state: 'review',
                    errorStatus: error.status,
                  });
                }
              }
            });
            clearUnreadableNames(ids);
            attempt = 0;
            continue;
          }
          if (error instanceof InvalidResponseError) reportUnreadableNames(ids);
          await this.backoff(attempt);
          if (this.stopRequested) return;
          attempt += 1;
          continue;
        }
        await db.transaction(
          'rw',
          db.preservedNames,
          db.suggestions,
          async () => {
            if (this.sessionGeneration !== generation) return;
            for (const sent of batch) {
              const current = await db.preservedNames.get(sent.id);
              if (
                !current ||
                current.state !== 'pending' ||
                current.name !== sent.name
              )
                continue;
              // The server now holds the name: keep it known locally once the row is gone, without a refetch.
              const key = nameKey(current.name);
              if (!(await db.suggestions.get(key))) {
                await db.suggestions.put({
                  name: current.name,
                  nameKey: key,
                  useCount: 1,
                  lastUsedAt: current.createdAt,
                });
              }
              if (
                current.source === 'item-not-added' &&
                !current.noticeDismissed
              ) {
                await db.preservedNames.update(sent.id, { state: 'saved' });
              } else {
                await db.preservedNames.delete(sent.id);
              }
            }
          },
        );
        attempt = 0;
      }
    } finally {
      this.preserving = false;
      if (this.preservationRequested) await this.flushPreservedNames();
    }
  }

  private async send(
    mutation: QueuedMutation,
    generation: number,
  ): Promise<SendResult> {
    if (mutation.kind === 'updateItem' && lacksFavoriteTime(mutation)) {
      // Without its action time the server cannot order the change: never send it, and never drop it.
      return {
        outcome: 'blocked',
        rejection: {
          blocked: { reason: 'missingFavoriteTime', status: 400 },
        },
      };
    }
    const { path, init } = toRequest(mutation);
    try {
      // Nothing is settled until the whole body answers the change; otherwise the same id and payload are resent.
      const response = parseAck(
        mutation,
        await this.deps.request<unknown>(path, init),
      ) as SendResult['response'];
      return { outcome: 'sent', response };
    } catch (error) {
      if (this.sessionGeneration !== generation || this.stopRequested) {
        return { outcome: 'stale' };
      }
      if (error instanceof InvalidResponseError) {
        return { outcome: 'unreadable' };
      }
      if (!(error instanceof ApiError)) return { outcome: 'retry' }; // network error
      if (mutation.kind === 'putItem' && error.status === 404) {
        return { outcome: 'missing-create' };
      }
      if (mutation.kind === 'putItem' && error.status === 403) {
        return { outcome: 'blocked-create' };
      }
      if (mutation.kind === 'updateList' && error.status === 404) {
        return { outcome: 'gone' };
      }
      const action = classifyStatus(error.status);
      if (action === 'auth') {
        this.paused = true;
        this.deps.onAuthRequired();
      } else if (action === 'drop') {
        if (mutation.kind === 'putBarcode') {
          return { outcome: 'rejected-pairing', status: error.status };
        }
        if (mutation.kind === 'updateItem') {
          // The patch stays queued for reconciliation instead of being dropped.
          return {
            outcome: 'blocked',
            rejection: parseRejection(error.status, error.body),
          };
        }
        if (mutation.kind === 'updateList') {
          return {
            outcome: 'blocked-list',
            listRejection: parseListRejection(error.status, error.body),
          };
        }
        if (mutation.kind === 'transferItem') {
          return {
            outcome: 'blocked-transfer',
            transferBlock: parseTransferRejection(error.status, error.body),
          };
        }
        return { outcome: action, status: error.status };
      }
      return { outcome: action };
    }
  }

  /**
   * An accepted edit leaves the queue; its response rebases the item's next unsent edit and, when
   * overlapping fields kept the server's value, records the attempted values for review.
   * The household sync cursor is not moved: other members' changes may lie between it and `version`.
   */
  private async settleUpdate(
    entry: OutboxEntry,
    mutation: UpdateItemMutation,
    response: ItemMutationResponse,
  ): Promise<void> {
    await db.transaction(
      'rw',
      [db.items, db.outbox, db.itemConflicts, db.listConflicts],
      async () => {
        await db.outbox.delete(entry.seq);
        await rebaseNextUnsentEdit(mutation.itemId, response.itemRevision);
        if (response.conflicts.length > 0) {
          await db.itemConflicts.put({
            mutationId: mutation.id,
            listId: mutation.listId,
            itemId: mutation.itemId,
            conflicts: response.conflicts,
            recordedAt: new Date().toISOString(),
          });
        }
        const pending = await pendingTargets();
        if (!pending.has(response.item.id)) await db.items.put(response.item);
      },
    );
  }

  /** Keeps a rejected edit queued, marked blocked, and refreshes the item from the server. */
  private async blockUpdate(
    entry: OutboxEntry,
    { blocked, item }: ReturnType<typeof parseRejection>,
  ): Promise<void> {
    if (item) {
      await db.transaction('rw', [db.items, db.outbox], async () => {
        await db.outbox.update(entry.seq, { blocked });
        await db.items.put(item);
      });
      return;
    }
    await withResync([db.outbox], () =>
      db.outbox.update(entry.seq, { blocked }),
    );
    await this.pull();
  }

  /** An accepted pairing leaves the queue; the server's row replaces the optimistic one unless a newer pairing of that code is queued. */
  private async settlePairing(
    entry: OutboxEntry,
    response: PutBarcodePairingResponse,
  ): Promise<void> {
    await db.transaction('rw', [db.outbox, db.barcodes], async () => {
      await db.outbox.delete(entry.seq);
      if (!(await pendingBarcodes()).has(response.pairing.barcode)) {
        await db.barcodes.put(response.pairing);
      }
    });
  }

  /**
   * A pairing the server rejected leaves the queue for good. The local row goes back to what it was before the scan
   * (or is removed), and the rejection is kept until the member dismisses it. When a later scan of the same code is
   * still queued, its row stays and that entry inherits the earlier `previous`, so a second rejection reverts further.
   */
  private async rejectPairing(
    entry: OutboxEntry,
    status: number,
  ): Promise<void> {
    const { mutation } = entry;
    if (mutation.kind !== 'putBarcode') return;
    await db.transaction(
      'rw',
      [db.outbox, db.barcodes, db.pairingRejections],
      async () => {
        await db.outbox.delete(entry.seq);
        const later = (await db.outbox.orderBy('seq').toArray()).find(
          (queued) =>
            queued.mutation.kind === 'putBarcode' &&
            queued.mutation.barcode === mutation.barcode,
        );
        if (later && later.mutation.kind === 'putBarcode') {
          await db.outbox.update(later.seq, {
            mutation: { ...later.mutation, previous: mutation.previous },
          });
        } else if (mutation.previous) {
          await db.barcodes.put({
            barcode: mutation.barcode,
            name: mutation.previous.name,
            version: mutation.previous.version,
            updatedAt: mutation.previous.updatedAt,
            deletedAt: null,
          });
        } else {
          await db.barcodes.delete(mutation.barcode);
        }
        await db.pairingRejections.put({
          barcode: mutation.barcode,
          name: mutation.name,
          status,
          recordedAt: new Date().toISOString(),
        });
      },
    );
  }

  /**
   * An accepted write leaves the queue together with its merged-id remap and the server row. When any of them
   * fails, the entry stays queued and is sent again.
   */
  private async settleWrite(
    seq: number,
    mutation: Parameters<SyncEngine['applyWriteResult']>[0],
    response: WriteResponse | undefined,
  ): Promise<void> {
    await db.transaction(
      'rw',
      [db.lists, db.items, db.outbox, db.listConflicts],
      async () => {
        await removeEntry(seq);
        await this.applyWriteResult(mutation, response);
      },
    );
  }

  /** Takes the server's authoritative row from a write response, unless newer changes are queued. */
  private async applyWriteResult(
    mutation: Exclude<
      QueuedMutation,
      | UpdateItemMutation
      | UpdateListMutation
      | TransferItemMutation
      | PutBarcodeMutation
    >,
    response: WriteResponse | undefined,
  ): Promise<void> {
    if (!response) return;
    // A list move answers with the winning row, which a pull may have brought while the move was still queued.
    const isList =
      mutation.kind === 'putList' ||
      mutation.kind === 'deleteList' ||
      mutation.kind === 'moveList';
    const row = isList ? response.list : response.item;
    if (!row) return;
    const requestedId =
      mutation.kind === 'putList' || mutation.kind === 'deleteList'
        ? mutation.listId
        : mutation.kind === 'putItem' || mutation.kind === 'deleteItem'
          ? mutation.itemId
          : undefined;
    if (response.mergedFromId && requestedId) {
      await remapLocalId(isList ? 'list' : 'item', requestedId, row.id);
    }
    if (isList) {
      await putServerList(row as ShoppingList);
      return;
    }
    const pending = await pendingTargets();
    if (pending.has(row.id)) return;
    await db.items.put(row as ListItem);
  }

  /**
   * Pulls changes since the cursor. While the resync marker is set (after a change was taken back) it fetches a
   * full snapshot and replaces local lists and items.
   */
  async pull(): Promise<void> {
    if (this.pulling) {
      this.pullAgain = true;
      return;
    }
    this.pulling = true;
    try {
      do {
        this.pullAgain = false;
        const marker = await getMeta<string>('resync');
        const since =
          marker === undefined ? ((await getMeta<number>('cursor')) ?? 0) : 0;
        const generation = this.sessionGeneration;
        const body = await this.deps
          .request<unknown>(`/api/sync?since=${since}`)
          .catch((error: unknown) => {
            // An answer of an ended session raises nothing.
            if (this.sessionGeneration !== generation) return undefined;
            throw error;
          });
        if (this.sessionGeneration !== generation) return;
        const response = parseSyncResponse(body);
        try {
          await this.applyPull(response, marker);
        } catch {
          reportSourceFailure('pull');
          return;
        }
        clearSourceFailure('pull');
        clearUnreadablePull();
      } while (this.pullAgain);
    } catch (error) {
      if (error instanceof InvalidResponseError) reportUnreadablePull();
      if (error instanceof ApiError && error.status === 401) {
        this.paused = true;
        this.deps.onAuthRequired();
      }
      // Other failures (offline, 5xx): the next trigger pulls again.
    } finally {
      this.pulling = false;
    }
  }

  /**
   * Writes pulled rows; rows with queued local changes are left for the outbox to settle. `marker` is the
   * resync marker the request was sent with: only that one is cleared.
   */
  private async applyPull(
    response: SyncResponse,
    marker: string | undefined,
  ): Promise<void> {
    const replace = marker !== undefined || response.full;
    await db.transaction(
      'rw',
      [db.lists, db.items, db.outbox, db.meta, db.listConflicts, db.barcodes],
      async () => {
        const [pending, pendingFields, localLists] = await Promise.all([
          pendingTargets(),
          pendingListFields(),
          db.lists.toArray(),
        ]);
        if (replace) {
          await db.lists
            .filter(
              (list) => !pending.has(list.id) && !pendingFields.has(list.id),
            )
            .delete();
          await db.items.filter((item) => !pending.has(item.id)).delete();
        }
        const local = new Map(localLists.map((list) => [list.id, list]));
        await db.lists.bulkPut(
          response.lists
            .filter((list) => !pending.has(list.id))
            .map((list) =>
              mergePendingFields(
                list,
                local.get(list.id),
                pendingFields.get(list.id),
              ),
            ),
        );
        const gone = response.lists
          .filter((list) => list.deletedAt !== null)
          .map((list) => list.id);
        if (gone.length > 0) {
          await db.listConflicts.where('listId').anyOf(gone).delete();
        }
        await db.items.bulkPut(
          response.items.filter((item) => !pending.has(item.id)),
        );
        // A pairing with a queued scan keeps its optimistic row; the queue settles it.
        const pendingCodes = await pendingBarcodes();
        if (replace) {
          await db.barcodes
            .filter((row) => !pendingCodes.has(row.barcode))
            .delete();
        }
        await db.barcodes.bulkPut(
          response.barcodes.filter(
            (pairing) =>
              pairing.deletedAt === null && !pendingCodes.has(pairing.barcode),
          ),
        );
        await db.barcodes.bulkDelete(
          response.barcodes
            .filter(
              (pairing) =>
                pairing.deletedAt !== null &&
                !pendingCodes.has(pairing.barcode),
            )
            .map((pairing) => pairing.barcode),
        );
        const cursor = (await getMeta<number>('cursor')) ?? 0;
        // A replace is a fresh snapshot, so its version is the cursor even if lower.
        await setMeta(
          'cursor',
          replace ? response.version : Math.max(cursor, response.version),
        );
        if (
          marker !== undefined &&
          (await getMeta<string>('resync')) === marker
        ) {
          await db.meta.delete('resync');
        }
      },
    );
  }
}

export const syncEngine = new SyncEngine({
  onError: reportDropped,
  onAuthRequired: requireAuth,
});
