import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import type { ListItem } from '@pantry-pal/shared';
import type { RowControls } from '../services/ordering';
import { dragData } from '../test/dragData';
import { ItemRow } from './ItemRow';

const item: ListItem = {
  id: 'item-1',
  listId: 'list-1',
  name: 'Milk',
  crossedOffAt: null,
  favorite: false,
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
          onFavorite={vi.fn()}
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

  it('keeps ordinary actions available during a pending transfer but hides new transfers', async () => {
    const user = userEvent.setup();
    render(
      <ul>
        <ItemRow
          item={item}
          allItems={[item]}
          highlighted={false}
          onToggle={vi.fn()}
          onRename={vi.fn()}
          onFavorite={vi.fn()}
          onDelete={vi.fn()}
          transfer={{
            destinations: [],
            onTransfer: vi.fn(),
            lock: {
              role: 'source',
              action: 'copy',
              listName: 'Pantry',
              review: false,
            },
          }}
        />
      </ul>,
    );

    await user.click(screen.getByRole('button', { name: 'Actions for Milk' }));

    expect(screen.getByRole('menuitem', { name: 'Rename' })).toBeVisible();
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeVisible();
    expect(screen.queryByRole('menuitem', { name: /Copy Milk/ })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: /Move Milk/ })).toBeNull();
  });

  it('holds a review-required row until the member resolves the transfer', async () => {
    const user = userEvent.setup();
    const onToggle = vi.fn();
    render(
      <ul>
        <ItemRow
          item={item}
          allItems={[item]}
          highlighted={false}
          onToggle={onToggle}
          onRename={vi.fn()}
          onFavorite={vi.fn()}
          onDelete={vi.fn()}
          transfer={{
            destinations: [],
            onTransfer: vi.fn(),
            lock: {
              role: 'destination',
              action: 'copy',
              listName: 'Market',
              review: true,
            },
          }}
        />
      </ul>,
    );

    const toggle = screen.getByRole('button', { name: 'Cross off Milk' });
    const menu = screen.getByRole('button', { name: 'Actions for Milk' });
    await user.click(toggle);
    await user.click(menu);

    expect(onToggle).not.toHaveBeenCalled();
    expect(menu).toHaveAttribute('aria-expanded', 'false');
    expect(toggle).toHaveAttribute('aria-disabled', 'true');
  });
});

const crossed: ListItem = {
  ...item,
  name: 'Oat milk',
  crossedOffAt: '2026-01-02T00:00:00.000Z',
};

function setup(row: ListItem = item, others: ListItem[] = []) {
  const onRename = vi.fn().mockResolvedValue(undefined);
  const onDelete = vi.fn().mockResolvedValue(undefined);
  const onToggle = vi.fn().mockResolvedValue(undefined);
  const onFavorite = vi.fn().mockResolvedValue(undefined);
  const view = (current: ListItem) => (
    <ul>
      <ItemRow
        item={current}
        allItems={[current, ...others]}
        highlighted={false}
        onToggle={onToggle}
        onRename={onRename}
        onFavorite={onFavorite}
        onDelete={onDelete}
      />
    </ul>
  );
  const utils = render(view(row));
  return {
    ...utils,
    view,
    onFavorite,
    onRename,
    onDelete,
    onToggle,
    user: userEvent.setup(),
  };
}

const openRename = async (
  user: ReturnType<typeof userEvent.setup>,
  name: string,
) => {
  await user.click(screen.getByRole('button', { name: `Actions for ${name}` }));
  await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
  return screen.getByLabelText(`New name for ${name}`) as HTMLInputElement;
};

describe('ItemRow rename from the menu', () => {
  it.each([
    ['an active item', item],
    ['a crossed-off item', crossed],
  ])(
    'closes the menu and opens the editor with the whole name selected for %s',
    async (_c, row) => {
      const { user } = setup(row);
      const menu = screen.getByRole('button', {
        name: `Actions for ${row.name}`,
      });
      expect(menu).toHaveAttribute('aria-expanded', 'false');
      expect(menu).not.toHaveAttribute('aria-controls');
      await user.click(menu);
      expect(menu).toHaveAttribute('aria-expanded', 'true');
      const controlled = document.getElementById(
        menu.getAttribute('aria-controls')!,
      );
      expect(controlled).toContainElement(
        screen.getByRole('menuitem', { name: 'Rename' }),
      );
      expect(screen.getByRole('menuitem', { name: 'Delete' })).toBeVisible();

      await user.click(screen.getByRole('menuitem', { name: 'Rename' }));

      const input = screen.getByLabelText(`New name for ${row.name}`);
      expect(input).toHaveFocus();
      expect(input).toHaveValue(row.name);
      expect((input as HTMLInputElement).selectionStart).toBe(0);
      expect((input as HTMLInputElement).selectionEnd).toBe(row.name.length);
      expect(
        screen.queryByRole('menuitem', { name: 'Delete' }),
      ).not.toBeInTheDocument();
    },
  );

  it('collapses the menu again when the menu button is pressed twice', async () => {
    const { user } = setup();
    const menu = screen.getByRole('button', { name: 'Actions for Milk' });

    await user.click(menu);
    await user.click(menu);

    expect(menu).toHaveAttribute('aria-expanded', 'false');
    expect(menu).not.toHaveAttribute('aria-controls');
    expect(
      screen.queryByRole('menuitem', { name: 'Rename' }),
    ).not.toBeInTheDocument();
  });

  it.each(['{Enter}', ' '])(
    'opens the menu and chooses Rename from the keyboard with %j',
    async (key) => {
      const { user } = setup();
      screen.getByRole('button', { name: 'Actions for Milk' }).focus();

      await user.keyboard('{Enter}');
      expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus();
      await user.keyboard(key);

      const input =
        screen.getByLabelText<HTMLInputElement>('New name for Milk');
      expect(input).toHaveFocus();
      expect([input.selectionStart, input.selectionEnd]).toEqual([0, 4]);
    },
  );
  it('does not open the editor or change anything when only the menu opens', async () => {
    const { user, onRename, onToggle, onDelete } = setup();

    await user.click(screen.getByRole('button', { name: 'Actions for Milk' }));

    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(onRename).not.toHaveBeenCalled();
    expect(onToggle).not.toHaveBeenCalled();
    expect(onDelete).not.toHaveBeenCalled();
  });

  it.each([
    [
      'Cancel',
      async (u: ReturnType<typeof userEvent.setup>) =>
        u.click(screen.getByRole('button', { name: 'Cancel' })),
    ],
    [
      'Escape',
      async (u: ReturnType<typeof userEvent.setup>) => u.keyboard('{Escape}'),
    ],
  ])(
    'leaves the name unchanged and focuses the cross-off button on %s',
    async (_c, cancel) => {
      const { user, onRename } = setup();
      const input = await openRename(user, 'Milk');
      await user.type(input, ' and eggs');

      await cancel(user);

      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Cross off Milk' }),
      ).toHaveFocus();
      expect(onRename).not.toHaveBeenCalled();
    },
  );

  it('focuses the restore button of a crossed-off item on Escape', async () => {
    const { user } = setup(crossed);
    await openRename(user, 'Oat milk');

    await user.keyboard('{Escape}');

    expect(
      screen.getByRole('button', { name: 'Restore Oat milk' }),
    ).toHaveFocus();
  });

  it('saves the new name and focuses the button carrying the saved name', async () => {
    const { user, onRename, view, rerender } = setup();
    const input = await openRename(user, 'Milk');
    await user.clear(input);
    await user.type(input, 'Oat  milk');
    onRename.mockImplementation(async () => {
      rerender(view({ ...item, name: 'Oat milk' }));
    });

    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(onRename).toHaveBeenCalledWith(item, 'Oat Milk');
    expect(
      screen.getByRole('button', { name: 'Cross off Oat milk' }),
    ).toHaveFocus();
  });

  it('focuses the toggle even when the item prop updates after the editor closed', async () => {
    const { user, view, rerender } = setup();
    const input = await openRename(user, 'Milk');
    await user.clear(input);
    await user.type(input, 'Oat milk');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    rerender(view({ ...item, name: 'Oat milk' }));

    expect(
      screen.getByRole('button', { name: 'Cross off Oat milk' }),
    ).toHaveFocus();
  });

  it.each(['Milk', '  Milk '])(
    'closes without renaming when the saved name is unchanged (%j)',
    async (typed) => {
      const { user, onRename } = setup();
      const input = await openRename(user, 'Milk');
      await user.clear(input);
      await user.type(input, typed);

      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(onRename).not.toHaveBeenCalled();
      expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
      expect(
        screen.getByRole('button', { name: 'Cross off Milk' }),
      ).toHaveFocus();
    },
  );

  it('does not rename when the typed text equals the saved name apart from spacing', async () => {
    const { user, onRename } = setup();
    const input = await openRename(user, 'Milk');
    await user.clear(input);
    await user.type(input, '  Milk {Enter}');

    expect(onRename).not.toHaveBeenCalled();
  });

  it('sends nothing when the typed lower-case text title-cases to the saved name', async () => {
    const { user, onRename } = setup();
    const input = await openRename(user, 'Milk');
    await user.clear(input);
    await user.type(input, 'milk{Enter}');

    expect(onRename).not.toHaveBeenCalled();
    expect(screen.queryByRole('textbox')).toBeNull();
  });

  it('still renames when only the case changes', async () => {
    const { user, onRename } = setup();
    const input = await openRename(user, 'Milk');
    await user.clear(input);
    await user.type(input, 'MILK{Enter}');

    expect(onRename).toHaveBeenCalledWith(item, 'MILK');
  });

  it('accepts exactly 200 characters and rejects 201, whitespace and duplicates', async () => {
    const other: ListItem = { ...item, id: 'item-2', name: 'Eggs' };
    const { user, onRename } = setup(item, [other]);
    const input = await openRename(user, 'Milk');

    const attempt = async (text: string) => {
      await user.clear(input);
      if (text) await user.paste(text);
      await user.click(screen.getByRole('button', { name: 'Save' }));
    };

    await attempt('a'.repeat(201));
    expect(screen.getByRole('alert')).toHaveTextContent(
      'at most 200 characters',
    );
    await attempt('   ');
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an item name.');
    await attempt(' EGGS ');
    expect(screen.getByRole('alert')).toHaveTextContent('already has an item');
    expect(input).toBeInTheDocument();
    expect(onRename).not.toHaveBeenCalled();

    await attempt('a'.repeat(200));
    expect(onRename).toHaveBeenCalledWith(item, `A${'a'.repeat(199)}`);
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('still deletes from the menu and toggles from the name', async () => {
    const { user, onDelete, onToggle } = setup();

    await user.click(screen.getByRole('button', { name: 'Cross off Milk' }));
    expect(onToggle).toHaveBeenCalledWith(item);
    await user.click(screen.getByRole('button', { name: 'Actions for Milk' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));

    expect(onDelete).toHaveBeenCalledWith(item);
  });

  it('reports when the editor opens and closes', async () => {
    const onEditingChange = vi.fn();
    const user = userEvent.setup();
    render(
      <ul>
        <ItemRow
          item={item}
          allItems={[item]}
          highlighted={false}
          onToggle={vi.fn()}
          onRename={vi.fn()}
          onDelete={vi.fn()}
          onEditingChange={onEditingChange}
        />
      </ul>,
    );

    await openRename(user, 'Milk');
    expect(onEditingChange).toHaveBeenLastCalledWith('item-1', true);
    await user.keyboard('{Escape}');
    expect(onEditingChange).toHaveBeenLastCalledWith('item-1', false);
  });
});

describe('ItemRow favourite', () => {
  const favourite: ListItem = { ...item, favorite: true };
  const openMenu = async (
    user: ReturnType<typeof userEvent.setup>,
    name = 'Milk',
  ) => user.click(screen.getByRole('button', { name: `Actions for ${name}` }));

  it('offers to mark a plain item as favourite from its menu', async () => {
    const { user, onFavorite } = setup();
    await openMenu(user);
    await user.click(
      screen.getByRole('menuitem', { name: 'Mark as favourite' }),
    );
    expect(onFavorite).toHaveBeenCalledTimes(1);
    expect(onFavorite).toHaveBeenCalledWith(item, true);
  });

  it('offers to remove the favourite of a favourite item and passes false', async () => {
    const { user, onFavorite } = setup(favourite);
    await openMenu(user);
    expect(
      screen.queryByRole('menuitem', { name: 'Mark as favourite' }),
    ).not.toBeInTheDocument();
    await user.click(
      screen.getByRole('menuitem', { name: 'Remove favourite' }),
    );
    expect(onFavorite).toHaveBeenCalledWith(favourite, false);
  });

  it('can be operated with the keyboard', async () => {
    const { user, onFavorite } = setup();
    screen.getByRole('button', { name: 'Actions for Milk' }).focus();
    await user.keyboard('{Enter}');
    await user.tab(); // Favourite
    expect(
      screen.getByRole('menuitem', { name: 'Mark as favourite' }),
    ).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onFavorite).toHaveBeenCalledTimes(1);

    await openMenu(user);
    screen.getByRole('menuitem', { name: 'Mark as favourite' }).focus();
    await user.keyboard(' ');
    expect(onFavorite).toHaveBeenCalledTimes(2);
  });

  it('shows no star and no favourite text for a plain item', () => {
    setup();
    expect(screen.queryByText('Favourite')).not.toBeInTheDocument();
    expect(document.querySelector('.item-row__star')).toBeNull();
  });

  it('shows a decorative star before the name and describes a favourite item as Favourite', () => {
    setup(favourite);
    const star = document.querySelector('.item-row__star');
    expect(star).toHaveAttribute('aria-hidden', 'true');
    const name = document.querySelector('.item-row__name');
    expect(star?.compareDocumentPosition(name!)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING,
    );
    const toggle = screen.getByRole('button', { name: 'Cross off Milk' });
    expect(toggle).toHaveAccessibleDescription('Favourite');
    expect(screen.getByText('Favourite')).toHaveClass('visually-hidden');
  });

  it('describes a crossed-off favourite as both crossed off and favourite', () => {
    setup({ ...crossed, favorite: true });
    const toggle = screen.getByRole('button', { name: 'Restore Oat milk' });
    expect(toggle).toHaveAccessibleDescription('Crossed off Favourite');
    expect(toggle).toHaveAttribute('aria-pressed', 'true');
    expect(document.querySelector('.item-row__star')).not.toBeNull();
  });

  it('closes the menu and keeps focus on the menu trigger after the toggle', async () => {
    const { user } = setup();
    await openMenu(user);
    await user.click(
      screen.getByRole('menuitem', { name: 'Mark as favourite' }),
    );
    expect(
      screen.queryByRole('menuitem', { name: 'Mark as favourite' }),
    ).not.toBeInTheDocument();
    expect(
      screen.getByRole('button', { name: 'Actions for Milk' }),
    ).toHaveFocus();
  });

  it('puts focus back on the menu trigger when the favourite value arrives and the row re-renders', async () => {
    const { user, view, rerender } = setup();
    await openMenu(user);
    await user.click(
      screen.getByRole('menuitem', { name: 'Mark as favourite' }),
    );
    // The page moves the row: focus is lost before the new state renders.
    (document.activeElement as HTMLElement).blur();
    rerender(view(favourite));
    expect(
      screen.getByRole('button', { name: 'Actions for Milk' }),
    ).toHaveFocus();
  });

  it('does not pull focus back later when the favourite change failed', async () => {
    const { user, view, rerender, onFavorite } = setup();
    onFavorite.mockRejectedValueOnce(new Error('failed'));
    await openMenu(user);
    await user.click(
      screen.getByRole('menuitem', { name: 'Mark as favourite' }),
    );
    const toggle = screen.getByRole('button', { name: 'Cross off Milk' });
    toggle.focus();
    rerender(view(favourite)); // arrives later through a sync, not through this tap
    expect(
      screen.getByRole('button', { name: 'Actions for Milk' }),
    ).not.toHaveFocus();
    expect(onFavorite).toHaveBeenCalledTimes(1);
  });

  it('keeps the favourite state when the item is renamed', async () => {
    const { user, onRename } = setup(favourite);
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByRole('textbox');
    await user.clear(input);
    await user.type(input, 'Oat milk{Enter}');
    expect(onRename).toHaveBeenCalledWith(favourite, 'Oat Milk');
    expect(onRename.mock.calls[0]![0].favorite).toBe(true);
  });
});

describe('ItemRow reordering', () => {
  const setupMove = (
    controls: Partial<RowControls<ListItem>> = {},
    row: ListItem = item,
    withMove = true,
  ) => {
    const onStep = vi.fn().mockResolvedValue(true);
    const onDrop = vi.fn();
    const move: RowControls<ListItem> = {
      canMoveUp: true,
      canMoveDown: true,
      onStep,
      onDrop,
      ...controls,
    };
    const view = (current: ListItem) => (
      <ul>
        <ItemRow
          item={current}
          allItems={[current]}
          highlighted={false}
          onToggle={vi.fn()}
          onRename={vi.fn()}
          onFavorite={vi.fn()}
          onDelete={vi.fn()}
          move={withMove ? move : undefined}
        />
      </ul>
    );
    return {
      ...render(view(row)),
      view,
      onStep,
      onDrop,
      user: userEvent.setup(),
    };
  };
  const openMenu = (user: ReturnType<typeof userEvent.setup>) =>
    user.click(screen.getByRole('button', { name: 'Actions for Milk' }));

  it('offers Move up and Move down in the menu of a movable item', async () => {
    const { user } = setupMove();

    await openMenu(user);

    expect(screen.getByRole('menuitem', { name: 'Move up' })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: 'Move down' })).toBeEnabled();
  });

  it('offers no move controls and is not draggable without them', async () => {
    const { user } = setupMove({}, crossed, false);

    await user.click(
      screen.getByRole('button', { name: 'Actions for Oat milk' }),
    );

    expect(screen.queryByRole('menuitem', { name: 'Move up' })).toBeNull();
    expect(screen.queryByRole('menuitem', { name: 'Move down' })).toBeNull();
    expect(screen.getByRole('listitem')).not.toHaveAttribute('draggable');
  });

  it.each([
    ['Move up', { canMoveUp: false }, 'Move down'],
    ['Move down', { canMoveDown: false }, 'Move up'],
  ])('disables %s at the edge of the group', async (edge, controls, other) => {
    const { user } = setupMove(controls);

    await openMenu(user);

    expect(screen.getByRole('menuitem', { name: edge })).toBeDisabled();
    expect(screen.getByRole('menuitem', { name: other })).toBeEnabled();
  });

  it.each([
    ['Move up', 'up'],
    ['Move down', 'down'],
  ])(
    'asks for the move, closes the menu and keeps focus on its button for %s',
    async (label, direction) => {
      const { user, onStep } = setupMove();
      await openMenu(user);

      await user.click(screen.getByRole('menuitem', { name: label }));

      expect(onStep).toHaveBeenCalledExactlyOnceWith(item, direction);
      expect(screen.queryByRole('menuitem', { name: label })).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Actions for Milk' }),
      ).toHaveFocus();
    },
  );

  it('is reachable and operable from the keyboard', async () => {
    const { user, onStep } = setupMove();
    await openMenu(user);

    screen.getByRole('menuitem', { name: 'Move down' }).focus();
    await user.keyboard('{Enter}');

    expect(onStep).toHaveBeenCalledExactlyOnceWith(item, 'down');
  });

  it('takes focus back to the menu button when the row renders at its new place', async () => {
    const { user, view, rerender } = setupMove();
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Move up' }));
    screen.getByRole('button', { name: 'Cross off Milk' }).focus();

    rerender(view({ ...item, position: 'A1' }));

    expect(
      screen.getByRole('button', { name: 'Actions for Milk' }),
    ).toHaveFocus();
  });

  it('does not pull focus later when the item did not move', async () => {
    const { user, view, rerender, onStep } = setupMove();
    onStep.mockResolvedValueOnce(false);
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Move up' }));
    screen.getByRole('button', { name: 'Cross off Milk' }).focus();

    rerender(view({ ...item, position: 'A1' })); // arrives later through a sync

    expect(
      screen.getByRole('button', { name: 'Actions for Milk' }),
    ).not.toHaveFocus();
  });

  it('is draggable and reports a row dropped on it', () => {
    const { onDrop } = setupMove();
    const row = screen.getByRole('listitem');

    fireEvent.drop(row, {
      dataTransfer: dragData({
        'application/x-pantry-pal-row-item-other': 'item-2',
      }),
    });

    expect(row).toHaveAttribute('draggable', 'true');
    expect(onDrop).toHaveBeenCalledExactlyOnceWith('item-2', 'item-1');
  });

  it('ignores a dropped row of the other favourite group', () => {
    const { onDrop } = setupMove();

    fireEvent.drop(screen.getByRole('listitem'), {
      dataTransfer: dragData({
        'application/x-pantry-pal-row-item-favorite': 'item-2',
      }),
    });

    expect(onDrop).not.toHaveBeenCalled();
  });

  it('is not draggable while the name is being edited', async () => {
    const { user } = setupMove();
    await openMenu(user);

    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));

    expect(screen.getByRole('listitem')).not.toHaveAttribute('draggable');
  });

  it('has no axe violations with the menu open', async () => {
    const { user, container } = setupMove();
    await openMenu(user);

    const { violations } = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });

    expect(violations).toEqual([]);
  });
});
