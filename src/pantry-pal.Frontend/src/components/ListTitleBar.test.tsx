import { createRef } from 'react';
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIST_COLORS } from '@pantry-pal/shared';
import type { ShoppingList } from '@pantry-pal/shared';
import { ListTitleBar } from './ListTitleBar';

const name = 'A very long list name for shopping';

function renderTitle(
  width: number,
  contentWidth: number,
  reducedMotion = false,
) {
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(width);
  vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(
    contentWidth,
  );
  vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(44);
  vi.stubGlobal(
    'matchMedia',
    vi.fn(() => ({
      matches: reducedMotion,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })),
  );
  return render(
    <MemoryRouter>
      <ListTitleBar name={name} headingRef={createRef<HTMLHeadingElement>()} />
    </MemoryRouter>,
  );
}

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('ListTitleBar', () => {
  it('leaves a fitting heading untouched and offers no replay', () => {
    renderTitle(300, 200);
    expect(screen.getByRole('heading', { level: 1, name })).not.toHaveClass(
      'items-title-bar__name--animating',
    );
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Back to lists' })).toHaveAttribute(
      'href',
      '/lists',
    );
  });

  it('animates once, returns to the start, and can restart while running', () => {
    vi.useFakeTimers();
    renderTitle(100, 300);
    const heading = screen.getByRole('heading', { level: 1, name });
    const replay = screen.getByRole('button', {
      name: `Replay full list name: ${name}`,
    });
    expect(heading).toHaveClass('items-title-bar__name--animating');

    act(() => vi.advanceTimersByTime(2000));
    expect(heading.scrollLeft).toBeGreaterThan(0);
    fireEvent.click(replay);
    expect(heading.scrollLeft).toBe(0);
    act(() => vi.advanceTimersByTime(4100));
    expect(heading.scrollLeft).toBe(0);
    expect(heading).not.toHaveClass('items-title-bar__name--animating');
  });

  it('shows the full wrapped name without motion and dismisses on Escape or scroll', () => {
    renderTitle(100, 300, true);
    const heading = screen.getByRole('heading', { level: 1, name });
    const trigger = screen.getByRole('button', {
      name: `Show full list name: ${name}`,
    });
    expect(heading).not.toHaveClass('items-title-bar__name--animating');
    fireEvent.click(trigger);
    expect(
      screen.getByRole('dialog', { name: 'Full list name' }),
    ).toHaveTextContent(name);
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    fireEvent.keyDown(screen.getByRole('button', { name: 'Close' }), {
      key: 'Escape',
    });
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
    fireEvent.click(trigger);
    const scrollContainer = heading.parentElement!.parentElement!;
    fireEvent.scroll(scrollContainer);
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    scrollContainer.scrollTop = 100;
    fireEvent.scroll(scrollContainer);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('closes the full-name dialog when focus moves to another title control', () => {
    renderTitle(100, 300, true);
    fireEvent.click(
      screen.getByRole('button', { name: `Show full list name: ${name}` }),
    );
    const close = screen.getByRole('button', { name: 'Close' });
    const back = screen.getByRole('link', { name: 'Back to lists' });

    fireEvent.focusOut(close, { relatedTarget: back });
    back.focus();

    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(back).toHaveFocus();
  });

  it('omits the Back link while the lists stay visible beside the list', () => {
    render(
      <MemoryRouter>
        <ListTitleBar
          name="Market"
          headingRef={createRef<HTMLHeadingElement>()}
          showBack={false}
        />
      </MemoryRouter>,
    );

    expect(screen.getByRole('heading', { name: 'Market' })).toBeVisible();
    expect(
      screen.queryByRole('link', { name: 'Back to lists' }),
    ).not.toBeInTheDocument();
  });
});

const market: ShoppingList = {
  id: 'list-1',
  name: 'Market',
  favorite: false,
  color: null,
  version: 1,
  listRevision: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
};

function renderActions(over: Partial<ShoppingList> = {}) {
  const list = { ...market, ...over };
  const actions = {
    list,
    allLists: [list],
    itemCount: 2,
    onRename: vi.fn().mockResolvedValue(undefined),
    onDelete: vi.fn().mockResolvedValue(undefined),
    onSetFavorite: vi.fn().mockResolvedValue(undefined),
    onSetColor: vi.fn().mockResolvedValue(undefined),
  };
  const view = render(
    <MemoryRouter>
      <ListTitleBar
        name={list.name}
        headingRef={createRef<HTMLHeadingElement>()}
        actions={actions}
      />
    </MemoryRouter>,
  );
  return { ...view, actions };
}

const trigger = () =>
  screen.getByRole('button', { name: 'Actions for Market' });

async function openMenu(user: ReturnType<typeof userEvent.setup>) {
  trigger().focus();
  await user.keyboard('{Enter}');
}

describe('ListTitleBar favourite', () => {
  it('shows a decorative star with the favourite state for a favourite list', () => {
    const { container } = renderActions({ favorite: true });
    expect(container.querySelector('.items-title-bar__star')).toHaveAttribute(
      'aria-hidden',
      'true',
    );
    expect(screen.getByText('Favourite list')).toHaveClass('visually-hidden');
    expect(
      screen.getByRole('heading', { level: 1, name: 'Market' }),
    ).toBeVisible();
  });

  it('shows neither star nor state text for a list that is not a favourite', () => {
    const { container } = renderActions();
    expect(container.querySelector('.items-title-bar__star')).toBeNull();
    expect(screen.queryByText('Favourite list')).not.toBeInTheDocument();
  });

  it('hides the star and state text while renaming', async () => {
    const user = userEvent.setup();
    const { container } = renderActions({ favorite: true });
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    expect(container.querySelector('.items-title-bar__star')).toBeNull();
    expect(screen.queryByText('Favourite list')).not.toBeInTheDocument();
  });

  it('offers adding for a list that is not a favourite and removing for one that is', async () => {
    const user = userEvent.setup();
    const first = renderActions();
    await openMenu(user);
    expect(
      screen.getByRole('menuitem', { name: 'Add to favourites' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('menuitem', { name: 'Remove from favourites' }),
    ).not.toBeInTheDocument();
    first.unmount();

    renderActions({ favorite: true });
    await openMenu(user);
    expect(
      screen.getByRole('menuitem', { name: 'Remove from favourites' }),
    ).toBeVisible();
    expect(
      screen.queryByRole('menuitem', { name: 'Add to favourites' }),
    ).not.toBeInTheDocument();
  });
});

describe('ListTitleBar colour', () => {
  it.each(LIST_COLORS)(
    'tints the title bar with the %s palette key',
    (color) => {
      const { container } = renderActions({ color });
      expect(container.querySelector('.items-title-bar')).toHaveClass(
        'items-title-bar',
        'tint',
        `tint--${color}`,
      );
    },
  );

  it.each([
    ['no colour', null],
    ['an unknown colour key', 'mauve'],
  ])('leaves the title bar untinted for %s', (_label, color) => {
    const { container } = renderActions({
      color: color as ShoppingList['color'],
    });
    expect(container.querySelector('.items-title-bar')?.className).toBe(
      'items-title-bar',
    );
  });

  it('lists the six colours and no colour as radios and checks only the current one', async () => {
    const user = userEvent.setup();
    renderActions({ color: 'teal' });
    await openMenu(user);
    const radios = screen.getAllByRole('menuitemradio');
    expect(radios.map((radio) => radio.textContent?.replace('✓', ''))).toEqual([
      'Red',
      'Orange',
      'Green',
      'Teal',
      'Blue',
      'Purple',
      'No colour',
    ]);
    expect(
      radios.filter((radio) => radio.getAttribute('aria-checked') === 'true'),
    ).toEqual([screen.getByRole('menuitemradio', { name: /Teal/ })]);
    expect(screen.getByRole('group', { name: 'Colour' })).toBeVisible();
  });

  it('checks no colour when the list has none', async () => {
    const user = userEvent.setup();
    renderActions();
    await openMenu(user);
    expect(
      screen.getByRole('menuitemradio', { name: /No colour/ }),
    ).toBeChecked();
    expect(
      screen.getByRole('menuitemradio', { name: /Red/ }),
    ).not.toBeChecked();
  });

  it('checks no radio for an unknown stored colour', async () => {
    const user = userEvent.setup();
    renderActions({ color: 'mauve' as ShoppingList['color'] });
    await openMenu(user);
    expect(
      screen
        .getAllByRole('menuitemradio')
        .filter((radio) => radio.getAttribute('aria-checked') === 'true'),
    ).toEqual([]);
  });
});

describe('ListTitleBar menu keyboard', () => {
  const labels = () =>
    Array.from(
      screen.getByRole('menu').querySelectorAll('[role^="menuitem"]'),
    ).map((item) => item.textContent?.replace('✓', ''));

  it('opens by keyboard, focuses the first item, and lists favourite and colour choices after rename and delete', async () => {
    const user = userEvent.setup();
    renderActions();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
    await openMenu(user);
    expect(trigger()).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus();
    expect(labels()).toEqual([
      'Rename',
      'Delete',
      'Add to favourites',
      'Red',
      'Orange',
      'Green',
      'Teal',
      'Blue',
      'Purple',
      'No colour',
    ]);
  });

  it('moves focus with the arrow keys and wraps at both ends', async () => {
    const user = userEvent.setup();
    renderActions();
    await openMenu(user);
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Delete' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(
      screen.getByRole('menuitem', { name: 'Add to favourites' }),
    ).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitemradio', { name: /Red/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}{ArrowUp}{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(
      screen.getByRole('menuitemradio', { name: /No colour/ }),
    ).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus();
  });

  it('jumps to the first and last item with Home and End', async () => {
    const user = userEvent.setup();
    renderActions();
    await openMenu(user);
    await user.keyboard('{End}');
    expect(
      screen.getByRole('menuitemradio', { name: /No colour/ }),
    ).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitem', { name: 'Rename' })).toHaveFocus();
  });

  it('closes on Escape and returns focus to the menu button', async () => {
    const user = userEvent.setup();
    renderActions();
    await openMenu(user);
    await user.keyboard('{ArrowDown}{Escape}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
    expect(trigger()).toHaveAttribute('aria-expanded', 'false');
  });

  it('closes when focus leaves the menu', async () => {
    const user = userEvent.setup();
    renderActions();
    await openMenu(user);
    const back = screen.getByRole('link', { name: 'Back to lists' });
    fireEvent.focusOut(document.activeElement!, { relatedTarget: back });
    back.focus();
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(back).toHaveFocus();
  });

  it('ignores the arrow keys while the menu is closed', async () => {
    const user = userEvent.setup();
    renderActions();
    trigger().focus();
    await user.keyboard('{ArrowDown}{End}');
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
  });

  it('has no axe violations with the menu open', async () => {
    const user = userEvent.setup();
    const { container } = renderActions({ favorite: true, color: 'green' });
    await openMenu(user);
    const { violations } = await axe.run(container, {
      rules: { 'color-contrast': { enabled: false } },
    });
    expect(violations).toEqual([]);
  });
});

describe('ListTitleBar announcements and focus', () => {
  const status = () => screen.getByRole('status');

  it('has an empty polite status region before any change', () => {
    renderActions();
    expect(status()).toBeEmptyDOMElement();
  });

  it('adds a favourite, closes the menu, returns focus, and announces it', async () => {
    const user = userEvent.setup();
    const { actions } = renderActions();
    await openMenu(user);
    await user.click(
      screen.getByRole('menuitem', { name: 'Add to favourites' }),
    );
    expect(actions.onSetFavorite).toHaveBeenCalledExactlyOnceWith(true);
    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger()).toHaveFocus();
    await waitFor(() =>
      expect(status()).toHaveTextContent('Added to favourites'),
    );
  });

  it('removes a favourite and announces it', async () => {
    const user = userEvent.setup();
    const { actions } = renderActions({ favorite: true });
    await openMenu(user);
    await user.click(
      screen.getByRole('menuitem', { name: 'Remove from favourites' }),
    );
    expect(actions.onSetFavorite).toHaveBeenCalledExactlyOnceWith(false);
    await waitFor(() =>
      expect(status()).toHaveTextContent('Removed from favourites'),
    );
  });

  it.each(LIST_COLORS)(
    'sets %s and announces the colour name',
    async (color) => {
      const user = userEvent.setup();
      const { actions } = renderActions();
      await openMenu(user);
      await user.click(
        screen.getAllByRole('menuitemradio')[LIST_COLORS.indexOf(color)]!,
      );
      expect(actions.onSetColor).toHaveBeenCalledExactlyOnceWith(color);
      const colorName = color[0]!.toUpperCase() + color.slice(1);
      await waitFor(() =>
        expect(status()).toHaveTextContent(`Colour set to ${colorName}`),
      );
      expect(trigger()).toHaveFocus();
    },
  );

  it('removes the colour and announces it', async () => {
    const user = userEvent.setup();
    const { actions } = renderActions({ color: 'red' });
    await openMenu(user);
    await user.click(screen.getByRole('menuitemradio', { name: /No colour/ }));
    expect(actions.onSetColor).toHaveBeenCalledExactlyOnceWith(null);
    await waitFor(() => expect(status()).toHaveTextContent('Colour removed'));
  });

  it('shows an alert, announces nothing, and keeps focus on the menu button when saving fails', async () => {
    const user = userEvent.setup();
    const { actions } = renderActions();
    actions.onSetFavorite.mockRejectedValueOnce(new Error('storage failed'));
    await openMenu(user);
    await user.click(
      screen.getByRole('menuitem', { name: 'Add to favourites' }),
    );
    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save this change',
    );
    expect(status()).toBeEmptyDOMElement();
    expect(trigger()).toHaveFocus();
  });

  it('clears the alert and the old announcement when the next choice starts', async () => {
    const user = userEvent.setup();
    const { actions } = renderActions();
    actions.onSetColor.mockRejectedValueOnce(new Error('storage failed'));
    await openMenu(user);
    await user.click(screen.getByRole('menuitemradio', { name: /Blue/ }));
    expect(await screen.findByRole('alert')).toBeVisible();
    await openMenu(user);
    await user.click(
      screen.getByRole('menuitem', { name: 'Add to favourites' }),
    );
    await waitFor(() =>
      expect(status()).toHaveTextContent('Added to favourites'),
    );
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
  });

  it('focuses the name field with its text selected when renaming and restores focus to the menu button on cancel', async () => {
    const user = userEvent.setup();
    renderActions();
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Rename' }));
    const input = screen.getByLabelText<HTMLInputElement>(
      'New name for Market',
    );
    expect(input).toHaveFocus();
    expect(input.selectionEnd).toBe('Market'.length);
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await waitFor(() => expect(trigger()).toHaveFocus());
  });

  it('focuses Cancel when asking to confirm a deletion and restores focus to the menu button on Escape', async () => {
    const user = userEvent.setup();
    const { actions } = renderActions();
    await openMenu(user);
    await user.click(screen.getByRole('menuitem', { name: 'Delete' }));
    expect(
      screen.getByRole('group', { name: 'Confirm deleting Market' }),
    ).toHaveTextContent('2 items');
    expect(trigger()).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(trigger()).toHaveFocus());
    expect(actions.onDelete).not.toHaveBeenCalled();
  });
});
