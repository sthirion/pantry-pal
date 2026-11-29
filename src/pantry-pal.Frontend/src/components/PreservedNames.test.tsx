import 'fake-indexeddb/auto';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllStores, db, setMeta } from '../services/db';
import { saveItem } from '../services/mutations';
import { enqueue } from '../services/outbox';
import {
  cancelPreservation,
  dismissNotAdded,
  retryBlockedCreate,
  retryPreservedName,
} from '../services/preservedNames';
import { syncEngine } from '../services/sync-engine';
import { PreservedNames } from './PreservedNames';

beforeEach(async () => {
  await clearAllStores();
  await setMeta('householdId', 'h1');
});

afterEach(() => vi.restoreAllMocks());

describe('preserved names recovery', () => {
  it('only shows names from the current household', async () => {
    await db.preservedNames.bulkAdd([
      {
        id: 'one',
        householdId: 'h1',
        name: 'Milk',
        source: 'deleted-list',
        state: 'pending',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
      {
        id: 'two',
        householdId: 'h2',
        name: 'Tea',
        source: 'deleted-list',
        state: 'pending',
        createdAt: '2026-01-01T00:00:00.000Z',
      },
    ]);

    render(<PreservedNames />);
    expect(
      await screen.findByText('Saving "Milk" for suggestions.'),
    ).toBeVisible();
    expect(
      screen.queryByText('Saving "Tea" for suggestions.'),
    ).not.toBeInTheDocument();
  });

  it.each(['pending', 'review'] as const)(
    'requires confirmation before keeping a %s name only on this device',
    async (state) => {
      await db.preservedNames.add({
        id: 'one',
        householdId: 'h1',
        name: 'Milk',
        source: 'deleted-list',
        state,
        errorStatus: state === 'review' ? 422 : undefined,
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      const user = userEvent.setup();
      render(<PreservedNames />);

      await user.click(
        await screen.findByRole('button', { name: 'Cancel saving name' }),
      );
      expect(
        screen.getByText(
          /request already in progress may still have succeeded/i,
        ),
      ).toBeVisible();
      expect(await db.preservedNames.get('one')).toMatchObject({
        state,
      });
      await user.click(
        screen.getByRole('button', { name: 'Confirm cancellation' }),
      );
      await waitFor(async () => {
        const entry = await db.preservedNames.get('one');
        expect(entry).toMatchObject({
          name: 'Milk',
          state: 'local-only',
        });
        expect(entry?.errorStatus).toBeUndefined();
      });
    },
  );

  it('validates a name before retrying a failed preservation', async () => {
    await db.preservedNames.add({
      id: 'one',
      householdId: 'h1',
      name: 'Milk',
      source: 'deleted-list',
      state: 'review',
      errorStatus: 422,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const flush = vi.spyOn(syncEngine, 'flush').mockResolvedValue();
    const user = userEvent.setup();
    render(<PreservedNames />);
    const input = await screen.findByRole('textbox', {
      name: 'Suggestion name',
    });

    await user.clear(input);
    await user.click(screen.getByRole('button', { name: 'Save and retry' }));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Enter a name of 1 to 200 characters.',
    );
    expect(flush).not.toHaveBeenCalled();
    await user.type(input, 'Oat milk');
    await user.click(screen.getByRole('button', { name: 'Save and retry' }));
    await waitFor(() => expect(flush).toHaveBeenCalledOnce());
    expect(await db.preservedNames.get('one')).toMatchObject({
      name: 'Oat milk',
      state: 'pending',
    });
  });

  it.each([
    ['pending', 'Its name is waiting to be saved for suggestions.'],
    ['review', 'Its name needs attention before it can be saved.'],
    ['local-only', 'Its name remains on this device.'],
    ['saved', 'Its name was saved for suggestions.'],
  ] as const)(
    'explains and dismisses a not-added item in the %s state',
    async (state, detail) => {
      await db.preservedNames.add({
        id: 'one',
        householdId: 'h1',
        name: 'Milk',
        source: 'item-not-added',
        state,
        createdAt: '2026-01-01T00:00:00.000Z',
      });
      const user = userEvent.setup();
      render(<PreservedNames />);

      expect(
        await screen.findByText(`"Milk" was not added to the list. ${detail}`),
      ).toHaveAttribute('role', 'status');
      await user.click(screen.getByRole('button', { name: 'Dismiss' }));

      await waitFor(() =>
        expect(
          screen.queryByText(/was not added to the list/),
        ).not.toBeInTheDocument(),
      );
      await waitFor(async () => {
        const entry = await db.preservedNames.get('one');
        if (state === 'saved') expect(entry).toBeUndefined();
        else expect(entry).toMatchObject({ state, noticeDismissed: true });
      });
    },
  );

  it('explains denied access and allows a blocked item create to be retried', async () => {
    await db.preservedNames.add({
      id: 'one',
      householdId: 'h1',
      name: 'Milk',
      source: 'deleted-list',
      state: 'review',
      errorStatus: 403,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    await saveItem('l', { name: 'Tea', crossedOff: false });
    const [queued] = await db.outbox.toArray();
    await db.outbox.update(queued!.seq, {
      blocked: { reason: 'rejected', status: 403 },
    });
    const flush = vi.spyOn(syncEngine, 'flush').mockResolvedValue();
    const user = userEvent.setup();
    render(<PreservedNames />);

    expect(
      await screen.findByText(/household access was denied/),
    ).toBeVisible();
    expect(screen.getByText(/list access was denied/)).toBeVisible();
    await user.click(screen.getByRole('button', { name: 'Retry adding item' }));

    await waitFor(() => expect(flush).toHaveBeenCalledOnce());
    expect((await db.outbox.get(queued!.seq))?.blocked).toBeUndefined();
  });

  it('shows an error when a recovery action cannot finish', async () => {
    await db.preservedNames.add({
      id: 'one',
      householdId: 'h1',
      name: 'Milk',
      source: 'deleted-list',
      state: 'review',
      errorStatus: 422,
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    vi.spyOn(syncEngine, 'flush').mockRejectedValue(new Error('offline'));
    const user = userEvent.setup();
    render(<PreservedNames />);

    await user.click(
      await screen.findByRole('button', { name: 'Save and retry' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not update this name.',
    );
    expect(await db.preservedNames.get('one')).toMatchObject({
      state: 'pending',
    });
  });

  it('rejects stale recovery actions without sending changes', async () => {
    const flush = vi.spyOn(syncEngine, 'flush').mockResolvedValue();
    await saveItem('l', { name: 'Tea', crossedOff: false });
    const [queued] = await db.outbox.toArray();

    await expect(retryPreservedName('missing', 'Milk')).rejects.toThrow();
    await expect(cancelPreservation('missing')).rejects.toThrow();
    await expect(dismissNotAdded('missing')).rejects.toThrow();
    await expect(retryBlockedCreate(queued!.seq)).rejects.toThrow();

    expect(flush).not.toHaveBeenCalled();
    expect((await db.outbox.get(queued!.seq))?.blocked).toBeUndefined();
  });

  it('rejects stale state and source transitions without altering records', async () => {
    const records = [
      { id: 'pending', state: 'pending' },
      { id: 'saved', state: 'saved' },
      { id: 'local', state: 'local-only' },
    ] as const;
    await db.preservedNames.bulkAdd(
      records.map((entry) => ({
        ...entry,
        householdId: 'h1',
        name: 'Milk',
        source: 'deleted-list' as const,
        createdAt: '2026-01-01T00:00:00.000Z',
      })),
    );
    const flush = vi.spyOn(syncEngine, 'flush').mockResolvedValue();

    await expect(retryPreservedName('pending', 'Tea')).rejects.toThrow();
    await expect(retryPreservedName('saved', 'Tea')).rejects.toThrow();
    await expect(cancelPreservation('saved')).rejects.toThrow();
    await expect(cancelPreservation('local')).rejects.toThrow();
    await expect(dismissNotAdded('pending')).rejects.toThrow();

    expect(await db.preservedNames.orderBy('id').toArray()).toMatchObject([
      { id: 'local', state: 'local-only', name: 'Milk' },
      { id: 'pending', state: 'pending', name: 'Milk' },
      { id: 'saved', state: 'saved', name: 'Milk' },
    ]);
    expect(flush).not.toHaveBeenCalled();
  });

  it('enforces the name length boundary before retrying', async () => {
    await db.preservedNames.add({
      id: 'one',
      householdId: 'h1',
      name: 'Milk',
      source: 'deleted-list',
      state: 'review',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const flush = vi.spyOn(syncEngine, 'flush').mockResolvedValue();

    await expect(retryPreservedName('one', ' '.repeat(3))).rejects.toThrow();
    await expect(retryPreservedName('one', 'x'.repeat(201))).rejects.toThrow();
    expect(await db.preservedNames.get('one')).toMatchObject({
      state: 'review',
    });
    await retryPreservedName('one', 'x'.repeat(200));

    expect(await db.preservedNames.get('one')).toMatchObject({
      name: 'x'.repeat(200),
      state: 'pending',
    });
    expect(flush).toHaveBeenCalledOnce();
  });

  it('does not offer or retry a blocked item update as a blocked create', async () => {
    await enqueue({
      id: 'edit',
      kind: 'updateItem',
      itemId: 'item',
      listId: 'list',
      baseItemRevision: 1,
      changes: { name: 'Tea' },
    });
    const [queued] = await db.outbox.toArray();
    await db.outbox.update(queued!.seq, {
      blocked: { reason: 'rejected', status: 403 },
    });
    const flush = vi.spyOn(syncEngine, 'flush').mockResolvedValue();
    render(<PreservedNames />);

    await expect(retryBlockedCreate(queued!.seq)).rejects.toThrow();
    expect(
      screen.queryByRole('button', { name: 'Retry adding item' }),
    ).not.toBeInTheDocument();
    expect((await db.outbox.get(queued!.seq))?.blocked?.status).toBe(403);
    expect(flush).not.toHaveBeenCalled();
  });

  it('hides dismissed notices and entries that need no action', async () => {
    await db.preservedNames.bulkAdd(
      (
        [
          { id: 'local', state: 'local-only', source: 'deleted-list' },
          { id: 'saved', state: 'saved', source: 'deleted-list' },
          {
            id: 'dismissed',
            state: 'pending',
            source: 'item-not-added',
            noticeDismissed: true,
          },
        ] as const
      ).map((entry) => ({
        ...entry,
        householdId: 'h1',
        name: entry.id,
        createdAt: '2026-01-01T00:00:00.000Z',
      })),
    );
    render(<PreservedNames />);

    expect(
      await screen.findByText('Saving "dismissed" for suggestions.'),
    ).toBeVisible();
    expect(
      screen.queryByText(/was not added to the list/),
    ).not.toBeInTheDocument();
    expect(screen.queryByText(/local|saved/)).not.toBeInTheDocument();
  });

  it('reports a recovery-store read failure', async () => {
    vi.spyOn(db.meta, 'get').mockRejectedValue(new Error('storage failed'));
    render(<PreservedNames />);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not load names waiting to be saved.',
    );
  });

  it('reports a failed blocked-create retry without losing the blocked entry', async () => {
    await saveItem('l', { name: 'Tea', crossedOff: false });
    const [queued] = await db.outbox.toArray();
    await db.outbox.update(queued!.seq, {
      blocked: { reason: 'rejected', status: 403 },
    });
    vi.spyOn(db.outbox, 'update').mockRejectedValueOnce(
      new Error('storage failed'),
    );
    const user = userEvent.setup();
    render(<PreservedNames />);

    await user.click(
      await screen.findByRole('button', { name: 'Retry adding item' }),
    );

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not update this name.',
    );
    expect((await db.outbox.get(queued!.seq))?.blocked?.status).toBe(403);
  });
});
