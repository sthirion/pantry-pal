import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import { LIST_COLORS } from '@pantry-pal/shared';
import type { ShoppingList } from '@pantry-pal/shared';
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
