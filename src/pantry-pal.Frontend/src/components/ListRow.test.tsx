import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it, vi } from 'vitest';
import { LIST_COLORS } from '@pantry-pal/shared';
import type { ShoppingList } from '@pantry-pal/shared';
import type { RowControls } from '../services/ordering';
import { dragData } from '../test/dragData';
import { ListRow } from './ListRow';

const list: ShoppingList = {
  id: 'list-1',
  name: 'Market',
  favorite: false,
  color: null,
  version: 1,
  listRevision: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
};

function Location() {
  const { pathname } = useLocation();
  return <output aria-label="Current path">{pathname}</output>;
}

function renderRow(remaining: number, over: Partial<ShoppingList> = {}) {
  return render(
    <MemoryRouter initialEntries={['/lists']}>
      <Location />
      <ul>
        <ListRow list={{ ...list, ...over }} remaining={remaining} />
      </ul>
    </MemoryRouter>,
  );
}

describe('ListRow count', () => {
  it.each([
    [0, 'Market no items left', null],
    [1, 'Market 1 item left', '1'],
    [3, 'Market 3 items left', '3'],
    [1000, 'Market 1,000 items left', '1,000'],
    [123456, 'Market 123,456 items left', '123,456'],
  ])(
    'announces %i remaining items without repeating its count',
    (count, label, numeral) => {
      renderRow(count);
      const link = screen.getByRole('link', { name: label });
      const pill = link.querySelector('.count-pill');
      if (numeral === null) {
        expect(pill).toBeNull();
      } else {
        expect(pill).toHaveAttribute('aria-hidden', 'true');
        expect(pill).toHaveTextContent(numeral);
      }
    },
  );

  it('navigates when the count pill is activated', async () => {
    const user = userEvent.setup();
    renderRow(3);
    await user.click(screen.getByText('3'));
    expect(screen.getByLabelText('Current path')).toHaveTextContent(
      '/lists/list-1',
    );
  });
});

describe('ListRow selection', () => {
  const renderSelectable = (selected?: boolean) =>
    render(
      <MemoryRouter>
        <ul>
          <ListRow list={list} remaining={0} selected={selected} />
        </ul>
      </MemoryRouter>,
    );

  it('marks the selected list as the current page with a non-colour cue', () => {
    renderSelectable(true);

    expect(screen.getByRole('link', { current: 'page' })).toHaveAccessibleName(
      'Market no items left',
    );
    expect(screen.getByRole('listitem')).toHaveClass('list-row--selected');
  });

  it.each([[false], [undefined]])(
    'does not mark an unselected list (selected=%s)',
    (selected) => {
      renderSelectable(selected);

      expect(screen.getByRole('link')).not.toHaveAttribute('aria-current');
      expect(screen.getByRole('listitem')).not.toHaveClass(
        'list-row--selected',
      );
    },
  );
});

describe('ListRow favourite', () => {
  it('shows a decorative star and announces the favourite state in the link name', () => {
    renderRow(3, { favorite: true });
    const link = screen.getByRole('link', {
      name: 'Market Favourite 3 items left',
    });
    const star = link.querySelector('.list-row__star');
    expect(star).toHaveAttribute('aria-hidden', 'true');
    expect(star).toHaveTextContent('★');
    expect(link).toHaveTextContent('Favourite');
  });

  it('announces the favourite state when nothing is left', () => {
    renderRow(0, { favorite: true });
    expect(
      screen.getByRole('link', { name: 'Market Favourite no items left' }),
    ).toBeVisible();
  });

  it('shows no star or favourite text for a list that is not a favourite', () => {
    renderRow(3);
    const link = screen.getByRole('link', { name: 'Market 3 items left' });
    expect(link.querySelector('.list-row__star')).toBeNull();
    expect(link).not.toHaveTextContent('Favourite');
  });
});

describe('ListRow colour', () => {
  it.each(LIST_COLORS)('tints the row with the %s palette key', (color) => {
    renderRow(1, { color });
    expect(screen.getByRole('listitem')).toHaveClass(
      'list-row',
      'tint',
      `tint--${color}`,
    );
  });

  it('has six palette colours', () => {
    expect(LIST_COLORS).toHaveLength(6);
  });

  it.each([
    ['no colour', null],
    ['an unknown colour key', 'mauve'],
  ])('leaves the row untinted for %s', (_label, color) => {
    renderRow(1, { color: color as ShoppingList['color'] });
    const row = screen.getByRole('listitem');
    expect(row).toHaveClass('list-row', 'list-row--list');
    expect(
      screen.getByRole('link', { name: 'Market 1 item left' }),
    ).toBeVisible();
  });

  it('keeps the link name free of the colour', () => {
    renderRow(1, { color: 'blue', favorite: true });
    expect(
      screen.getByRole('link', { name: 'Market Favourite 1 item left' }),
    ).toBeVisible();
  });

  it('has no axe violations for a favourite, coloured row', async () => {
    const { container } = renderRow(2, { color: 'teal', favorite: true });
    const { violations } = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(violations).toEqual([]);
  });
});

describe('ListRow reordering', () => {
  const setupMove = (
    controls: Partial<RowControls<ShoppingList>> = {},
    row: ShoppingList = list,
    withMove = true,
  ) => {
    const onStep = vi.fn().mockResolvedValue(true);
    const onDrop = vi.fn();
    const move: RowControls<ShoppingList> = {
      canMoveUp: true,
      canMoveDown: true,
      onStep,
      onDrop,
      ...controls,
    };
    const view = (current: ShoppingList) => (
      <MemoryRouter>
        <ul>
          <ListRow
            list={current}
            remaining={0}
            move={withMove ? move : undefined}
          />
        </ul>
      </MemoryRouter>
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
    user.click(screen.getByRole('button', { name: 'Reorder Market' }));

  it('shows a Reorder menu button that starts collapsed', () => {
    setupMove();

    const trigger = screen.getByRole('button', { name: 'Reorder Market' });
    expect(trigger).toBeVisible();
    expect(trigger).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('menuitem', { name: 'Move up' })).toBeNull();
  });

  it('offers Move up and Move down once the menu is open', async () => {
    const { user } = setupMove();

    await openMenu(user);

    expect(
      screen.getByRole('button', { name: 'Reorder Market' }),
    ).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Move up' })).toBeEnabled();
    expect(screen.getByRole('menuitem', { name: 'Move down' })).toBeEnabled();
  });

  it('shows no menu and is not draggable without move controls', () => {
    setupMove({}, list, false);

    expect(screen.queryByRole('button', { name: 'Reorder Market' })).toBeNull();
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

      expect(onStep).toHaveBeenCalledExactlyOnceWith(list, direction);
      expect(screen.queryByRole('menuitem', { name: label })).toBeNull();
      expect(
        screen.getByRole('button', { name: 'Reorder Market' }),
      ).toHaveFocus();
    },
  );

  it('takes focus back to the menu button when the row renders at its new place', async () => {
    const { user, view, rerender } = setupMove();
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Move down' }));
    screen.getByRole('link').focus();

    rerender(view({ ...list, position: 'B1' }));

    expect(
      screen.getByRole('button', { name: 'Reorder Market' }),
    ).toHaveFocus();
  });

  it('is draggable and reports a list dropped on it', () => {
    const { onDrop, container } = setupMove();
    const row = container.querySelector('li');
    expect(row).not.toBeNull();

    fireEvent.drop(row!, {
      dataTransfer: dragData({
        'application/x-pantry-pal-row-list-other': 'list-2',
      }),
    });

    expect(row!).toHaveAttribute('draggable', 'true');
    expect(onDrop).toHaveBeenCalledExactlyOnceWith('list-2', 'list-1');
  });

  it('ignores a list dropped from the other favourite group', () => {
    const { onDrop } = setupMove();

    fireEvent.drop(screen.getByRole('listitem'), {
      dataTransfer: dragData({
        'application/x-pantry-pal-row-list-favorite': 'list-2',
      }),
    });

    expect(onDrop).not.toHaveBeenCalled();
  });

  it('starts a touch drag after holding the list name for 500 ms and drops on the row under the finger', () => {
    vi.useFakeTimers();
    try {
      const { onDrop, container } = setupMove();
      const link = screen.getByRole('link');
      const listRow = link.closest('li') as HTMLLIElement;
      const other = document.createElement('li');
      other.dataset.rowId = 'list-2';
      other.dataset.rowKind = 'list';
      other.dataset.rowGroup = 'other';
      container.append(other);
      Object.defineProperty(document, 'elementFromPoint', {
        configurable: true,
        value: () => other,
      });
      const send = (type: string, ending = false) => {
        const event = new Event(type, { bubbles: true, cancelable: true });
        const points = [{ clientX: 5, clientY: 5 }];
        Object.assign(event, {
          touches: ending ? [] : points,
          changedTouches: points,
        });
        act(() => {
          link.dispatchEvent(event);
        });
      };

      send('touchstart');
      act(() => vi.advanceTimersByTime(500));
      send('touchend', true);

      expect(listRow).not.toHaveClass('list-row--dragging');
      expect(onDrop).toHaveBeenCalledExactlyOnceWith('list-1', 'list-2');
    } finally {
      Reflect.deleteProperty(document, 'elementFromPoint');
      vi.useRealTimers();
    }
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
