import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { describe, expect, it } from 'vitest';
import type { ShoppingList } from '@pantry-pal/shared';
import { ListRow } from './ListRow';

const list: ShoppingList = {
  id: 'list-1',
  name: 'Market',
  version: 1,
  updatedAt: '2026-01-01T00:00:00.000Z',
  deletedAt: null,
};

function Location() {
  const { pathname } = useLocation();
  return <output aria-label="Current path">{pathname}</output>;
}

function renderRow(remaining: number) {
  return render(
    <MemoryRouter initialEntries={['/lists']}>
      <Location />
      <ul>
        <ListRow list={list} remaining={remaining} />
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

  it('navigates only when the link is activated', async () => {
    const user = userEvent.setup();
    renderRow(3);
    await user.click(screen.getByRole('listitem'));
    expect(screen.getByLabelText('Current path')).toHaveTextContent('/lists');
    const link = screen.getByRole('link', { name: 'Market 3 items left' });
    link.focus();
    await user.keyboard('{Enter}');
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
