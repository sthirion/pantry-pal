import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDismissiblePopup } from '../hooks/useDismissiblePopup';
import { FlyoutMenu } from './FlyoutMenu';

function Harness({ inert = false }: { inert?: boolean }) {
  const menu = useDismissiblePopup();
  return (
    <FlyoutMenu
      menu={menu}
      triggerClassName="icon-button"
      label="Actions"
      trigger="..."
      inert={inert}
    >
      <button type="button" role="menuitem">
        One
      </button>
      <button type="button" role="menuitem" disabled>
        Two
      </button>
      <button type="button" role="menuitem">
        Three
      </button>
    </FlyoutMenu>
  );
}

afterEach(() => vi.restoreAllMocks());

describe('FlyoutMenu', () => {
  it('focuses the first item on open and skips disabled items with the arrow keys', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Actions' }));
    expect(screen.getByRole('menuitem', { name: 'One' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'Three' })).toHaveFocus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('menuitem', { name: 'One' })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('menuitem', { name: 'Three' })).toHaveFocus();
    await user.keyboard('{Home}');
    expect(screen.getByRole('menuitem', { name: 'One' })).toHaveFocus();
  });

  it('does not open when inert but stays focusable and announced as disabled', async () => {
    const user = userEvent.setup();
    render(<Harness inert />);
    const trigger = screen.getByRole('button', { name: 'Actions' });

    await user.click(trigger);

    expect(screen.queryByRole('menu')).not.toBeInTheDocument();
    expect(trigger).toHaveAttribute('aria-disabled', 'true');
  });

  it('opens upward when there is no room below but room above', async () => {
    const user = userEvent.setup();
    vi.spyOn(window, 'innerHeight', 'get').mockReturnValue(600);
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockReturnValue({
      top: 500,
      bottom: 540,
    } as DOMRect);
    vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(300);
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Actions' }));

    expect(screen.getByRole('menu')).toHaveClass('flyout__panel--up');
  });

  it('opens downward when it fits', async () => {
    const user = userEvent.setup();
    render(<Harness />);

    await user.click(screen.getByRole('button', { name: 'Actions' }));

    expect(screen.getByRole('menu')).not.toHaveClass('flyout__panel--up');
  });
});
