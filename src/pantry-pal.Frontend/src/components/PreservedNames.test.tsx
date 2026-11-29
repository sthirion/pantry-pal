import 'fake-indexeddb/auto';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { clearAllStores, db, setMeta } from '../services/db';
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

  it('requires confirmation before keeping a name only on this device', async () => {
    await db.preservedNames.add({
      id: 'one',
      householdId: 'h1',
      name: 'Milk',
      source: 'deleted-list',
      state: 'pending',
      createdAt: '2026-01-01T00:00:00.000Z',
    });
    const user = userEvent.setup();
    render(<PreservedNames />);

    await user.click(
      await screen.findByRole('button', { name: 'Cancel saving name' }),
    );
    expect(
      screen.getByText(/request already in progress may still have succeeded/i),
    ).toBeVisible();
    expect(await db.preservedNames.get('one')).toMatchObject({
      state: 'pending',
    });
    await user.click(
      screen.getByRole('button', { name: 'Confirm cancellation' }),
    );
    await waitFor(async () =>
      expect(await db.preservedNames.get('one')).toMatchObject({
        name: 'Milk',
        state: 'local-only',
      }),
    );
  });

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
});
