import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ListItem } from '@pantry-pal/shared';
import { TransferChooser } from './TransferChooser';

const item: ListItem = {
  id: 'item-1',
  listId: 'list-1',
  name: 'Milk',
  crossedOffAt: null,
  favorite: false,
  version: 1,
  itemRevision: 1,
  position: null,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
};

function renderChooser(
  status: 'loading' | 'ready' | 'error',
  onRetry = vi.fn(),
) {
  return {
    onRetry,
    ...render(
      <TransferChooser
        item={item}
        action="copy"
        destinations={[]}
        status={status}
        onRetry={onRetry}
        onConfirm={vi.fn().mockResolvedValue(undefined)}
        onCancel={vi.fn()}
      />,
    ),
  };
}

describe('TransferChooser destination states', () => {
  it('announces loading instead of presenting an empty list', () => {
    renderChooser('loading');

    expect(screen.getByRole('status')).toHaveTextContent('Loading your lists');
    expect(screen.queryByText('There is no other list to choose.')).toBeNull();
  });

  it('announces a load error and retries the destination read', () => {
    const onRetry = vi.fn();
    renderChooser('error', onRetry);

    expect(screen.getByRole('alert')).toHaveTextContent(
      'Could not load your lists.',
    );
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));

    expect(onRetry).toHaveBeenCalledOnce();
  });

  it('shows the empty state only after a successful read', () => {
    renderChooser('ready');

    expect(screen.getByText('There is no other list to choose.')).toBeVisible();
  });
});
