import { fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { OfflineDetails } from './OfflineDetails';

describe('OfflineDetails', () => {
  it('opens with focus on Close and returns focus on Escape or toggle', async () => {
    const user = userEvent.setup();
    render(<OfflineDetails />);
    const trigger = screen.getByRole('button', { name: 'Offline details' });

    await user.click(trigger);
    expect(
      screen.getByRole('dialog', { name: 'Offline details' }),
    ).toHaveTextContent('You are offline. Changes are saved on this device.');
    expect(screen.getByRole('button', { name: 'Close' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();

    await user.click(trigger);
    await user.click(trigger);
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('closes without taking focus back when focus leaves', async () => {
    const user = userEvent.setup();
    render(
      <>
        <OfflineDetails />
        <button type="button">Elsewhere</button>
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Offline details' }));
    const elsewhere = screen.getByRole('button', { name: 'Elsewhere' });
    fireEvent.focusOut(screen.getByRole('button', { name: 'Close' }), {
      relatedTarget: elsewhere,
    });
    elsewhere.focus();
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(elsewhere).toHaveFocus();
  });
});
