import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import type { BlockedView, ConflictView } from '../hooks/useItemRecovery';
import { ItemRecovery } from './ItemRecovery';

const noop = () => vi.fn().mockResolvedValue(undefined);

function setup(conflicts: ConflictView[], blocked: BlockedView[]) {
  const handlers = {
    onKeepServer: noop(),
    onUseMine: noop(),
    onDiscard: noop(),
    onRetry: noop(),
  };
  const utils = render(
    <ItemRecovery conflicts={conflicts} blocked={blocked} {...handlers} />,
  );
  return { ...utils, ...handlers, user: userEvent.setup() };
}

const blockedFavourite = (favorite: boolean): BlockedView => ({
  seq: 3,
  itemName: 'Milk',
  reason: 'BASE_VERSION_EXPIRED',
  status: 409,
  changes: { favorite },
  details: [],
});

const favouriteConflict: ConflictView = {
  mutationId: 'm1',
  itemName: 'Milk',
  conflicts: [{ field: 'favorite', attemptedValue: true, serverValue: false }],
};

describe('ItemRecovery favourite changes', () => {
  it('shows the favourite value a blocked change tried to set, as Yes', () => {
    setup([], [blockedFavourite(true)]);
    const term = screen.getByText('Favourite', { selector: 'dt' });
    expect(
      within(term.closest('div')!).getByText('Your value: Yes'),
    ).toBeInTheDocument();
  });

  it('shows a blocked removal of a favourite as No', () => {
    setup([], [blockedFavourite(false)]);
    expect(screen.getByText('Your value: No')).toBeInTheDocument();
  });

  it('shows no favourite row for a blocked change that does not touch the favourite', () => {
    setup([], [{ ...blockedFavourite(true), changes: { name: 'Oat milk' } }]);
    expect(
      screen.queryByText('Favourite', { selector: 'dt' }),
    ).not.toBeInTheDocument();
    expect(screen.getByText('Name', { selector: 'dt' })).toBeInTheDocument();
  });

  it('explains a favourite change that lacks its action time', () => {
    setup([], [{ ...blockedFavourite(true), reason: 'missingFavoriteTime' }]);
    expect(
      screen.getByText(/favourite change to "Milk" is missing the time/),
    ).toBeInTheDocument();
  });

  it('shows the current and the attempted favourite value of a conflict', () => {
    setup([favouriteConflict], []);
    const term = screen.getByText('Favourite', { selector: 'dt' });
    const entry = term.closest('div')!;
    expect(within(entry).getByText('Current value: No')).toBeInTheDocument();
    expect(within(entry).getByText('Your value: Yes')).toBeInTheDocument();
  });

  it('resolves a favourite conflict with keyboard-operable buttons', async () => {
    const { user, onKeepServer, onUseMine } = setup([favouriteConflict], []);
    screen.getByRole('button', { name: 'Use my value for Milk' }).focus();
    await user.keyboard('{Enter}');
    expect(onUseMine).toHaveBeenCalledWith('m1');
    await user.click(
      screen.getByRole('button', { name: 'Keep current value of Milk' }),
    );
    expect(onKeepServer).toHaveBeenCalledWith('m1');
  });

  it('lets the member discard or retry a blocked favourite change', async () => {
    const { user, onDiscard, onRetry } = setup([], [blockedFavourite(true)]);
    await user.click(
      screen.getByRole('button', { name: 'Apply my change again for Milk' }),
    );
    expect(onRetry).toHaveBeenCalledWith(3);
    await user.click(
      screen.getByRole('button', { name: 'Discard my change to Milk' }),
    );
    expect(onDiscard).toHaveBeenCalledWith(3);
  });

  it('has no axe violations', async () => {
    const { container } = setup([favouriteConflict], [blockedFavourite(true)]);
    const results = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(results.violations).toEqual([]);
  });
});
