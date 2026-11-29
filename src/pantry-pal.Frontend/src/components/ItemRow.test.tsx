import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { ListItem } from '@pantry-pal/shared';
import { ItemRow } from './ItemRow';

const item: ListItem = {
  id: 'item-1',
  listId: 'list-1',
  name: 'Milk',
  crossedOffAt: null,
  version: 1,
  itemRevision: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
};

describe('ItemRow controls', () => {
  it('toggles only from its control, including Enter and Space', async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn().mockResolvedValue(undefined);
    render(
      <ul>
        <ItemRow
          item={item}
          allItems={[item]}
          highlighted={false}
          onToggle={onToggle}
          onRename={vi.fn()}
          onDelete={vi.fn()}
        />
      </ul>,
    );

    await user.click(screen.getByRole('listitem'));
    await user.click(screen.getByRole('button', { name: 'Actions for Milk' }));
    expect(onToggle).not.toHaveBeenCalled();
    const toggle = screen.getByRole('button', { name: 'Cross off Milk' });
    await user.click(toggle);
    expect(onToggle).toHaveBeenCalledTimes(1);
    toggle.focus();
    await user.keyboard('{Enter}');
    expect(onToggle).toHaveBeenCalledTimes(2);
    await user.keyboard(' ');
    expect(onToggle).toHaveBeenCalledTimes(3);
  });
});
