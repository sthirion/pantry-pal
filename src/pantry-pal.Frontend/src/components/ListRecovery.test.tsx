import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { describe, expect, it, vi } from 'vitest';
import type { ListReviewView } from '../hooks/useListRecovery';
import { ListRecovery } from './ListRecovery';

function view(over: Partial<ListReviewView> = {}): ListReviewView {
  return {
    key: 'k1',
    listId: 'list-1',
    listName: 'Market',
    field: 'color',
    kind: 'conflict',
    attemptedValue: 'red',
    serverValue: 'blue',
    details: [],
    ...over,
  };
}

function renderRecovery(entry: ListReviewView) {
  const onDismiss = vi.fn().mockResolvedValue(undefined);
  const onResubmit = vi.fn().mockResolvedValue(undefined);
  const result = render(
    <ListRecovery
      entries={[entry]}
      onDismiss={onDismiss}
      onResubmit={onResubmit}
    />,
  );
  return { ...result, onDismiss, onResubmit };
}

describe('ListRecovery button names', () => {
  it.each([
    [
      'a conflict',
      view(),
      ['Keep current', 'Use my value'],
      [
        'Keep current colour of Market',
        'Use my value for the colour of Market',
      ],
    ],
    [
      'a rejected edit',
      view({ kind: 'blocked', status: 400, serverValue: undefined }),
      ['Discard my change', 'Apply my change again'],
      [
        'Discard my change to the colour of Market',
        'Apply my change again to the colour of Market',
      ],
    ],
  ])(
    'starts each accessible name with its visible text for %s',
    (_, entry, visible, names) => {
      renderRecovery(entry);

      const buttons = screen.getAllByRole('button');

      expect(buttons.map((button) => button.textContent)).toEqual(visible);
      expect(
        buttons.map((button) => button.getAttribute('aria-label')),
      ).toEqual(names);
      for (const [index, text] of visible.entries()) {
        expect(names[index]).toContain(text);
      }
    },
  );

  it('sends each choice to its handler', async () => {
    const user = userEvent.setup();
    const { onDismiss, onResubmit } = renderRecovery(view());

    await user.click(screen.getByRole('button', { name: /^Keep current/ }));
    await user.click(screen.getByRole('button', { name: /^Use my value/ }));

    expect(onDismiss).toHaveBeenCalledWith('k1');
    expect(onResubmit).toHaveBeenCalledWith('k1');
  });

  it('renders nothing without entries', () => {
    const { container } = render(
      <ListRecovery entries={[]} onDismiss={vi.fn()} onResubmit={vi.fn()} />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it('has no accessibility violations', async () => {
    const { container } = renderRecovery(view());

    const results = await axe.run(container);

    expect(results.violations).toEqual([]);
  });
});
