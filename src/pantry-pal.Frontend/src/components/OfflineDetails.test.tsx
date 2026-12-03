import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { OFFLINE_NOTICE_MS, useOfflineNotice } from '../hooks/useOfflineNotice';
import { OfflineDetails } from './OfflineDetails';
import { SyncStatus } from './SyncStatus';

const statusOf = (online: boolean) => ({
  online,
  pendingCount: 0,
  reviewCount: 0,
});

function Harness({ online }: { online: boolean }) {
  const notice = useOfflineNotice(online);
  return (
    <>
      <OfflineDetails notice={notice} />
      <SyncStatus status={statusOf(online)} offlineNotice={notice} />
    </>
  );
}

const bar = () => document.querySelector('.sync-status');
const visible = () => bar()?.classList.contains('sync-status--visible');

beforeEach(() => vi.useFakeTimers({ shouldAdvanceTime: true }));
afterEach(() => vi.useRealTimers());

describe('OfflineDetails', () => {
  it('is a plain button named Offline, described by the message and its tooltip, with no popup or Close', () => {
    render(<Harness online={false} />);
    const button = screen.getByRole('button', { name: 'Offline' });

    expect(button).not.toHaveAttribute('aria-haspopup');
    expect(button).not.toHaveAttribute('aria-expanded');
    expect(button).toHaveAccessibleDescription(
      /You are offline\. Changes are saved on this device\..*Offline/,
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(
      screen.queryByRole('button', { name: 'Close' }),
    ).not.toBeInTheDocument();
  });

  it('has a tooltip with the same text, linked to the button', () => {
    render(<Harness online={false} />);

    const tip = screen.getByRole('tooltip');
    expect(tip).toHaveTextContent('Offline');
    expect(
      screen
        .getByRole('button', { name: 'Offline' })
        .getAttribute('aria-describedby'),
    ).toContain(tip.id);
  });
});

describe('offline notice', () => {
  it('shows at once when loaded offline, announces it once, and slides away after 5 seconds', () => {
    render(<Harness online={false} />);

    expect(visible()).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent(
      'You are offline. Changes are saved on this device.',
    );
    act(() => vi.advanceTimersByTime(OFFLINE_NOTICE_MS - 500));
    expect(visible()).toBe(true);
    act(() => vi.advanceTimersByTime(1000));
    expect(visible()).toBe(false);
    expect(screen.getByRole('status')).toBeEmptyDOMElement();
  });

  it('shows when the device goes offline and hides at once when it is back online', () => {
    const { rerender } = render(<Harness online />);
    expect(visible()).toBe(false);

    rerender(<Harness online={false} />);
    expect(visible()).toBe(true);

    rerender(<Harness online />);
    expect(visible()).toBe(false);
    expect(screen.queryByText(/You are offline/)).not.toBeInTheDocument();
  });

  it('is shown again for another 5 seconds when the icon is tapped', () => {
    render(<Harness online={false} />);
    act(() => vi.advanceTimersByTime(OFFLINE_NOTICE_MS));
    expect(visible()).toBe(false);

    // A tap, not keyboard focus, so nothing holds the notice open.
    fireEvent.click(screen.getByRole('button', { name: 'Offline' }));
    expect(visible()).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent('You are offline');
    act(() => vi.advanceTimersByTime(OFFLINE_NOTICE_MS));
    expect(visible()).toBe(false);
  });

  it('stays while the pointer is over it and counts 5 seconds again after it leaves', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness online={false} />);
    const notice = document.querySelector('.sync-status__inner')!;

    await user.hover(notice);
    act(() => vi.advanceTimersByTime(OFFLINE_NOTICE_MS * 3));
    expect(visible()).toBe(true);

    await user.unhover(notice);
    act(() => vi.advanceTimersByTime(OFFLINE_NOTICE_MS - 500));
    expect(visible()).toBe(true);
    act(() => vi.advanceTimersByTime(1000));
    expect(visible()).toBe(false);
  });

  it('stays while keyboard focus is on the icon and restarts the countdown on blur', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness online={false} />);

    await user.tab();
    expect(screen.getByRole('button', { name: 'Offline' })).toHaveFocus();
    act(() => vi.advanceTimersByTime(OFFLINE_NOTICE_MS * 3));
    expect(visible()).toBe(true);

    await user.tab();
    act(() => vi.advanceTimersByTime(OFFLINE_NOTICE_MS));
    expect(visible()).toBe(false);
  });

  it('hides at once on Escape', async () => {
    const user = userEvent.setup({ advanceTimers: vi.advanceTimersByTime });
    render(<Harness online={false} />);
    expect(visible()).toBe(true);

    await user.keyboard('{Escape}');

    expect(visible()).toBe(false);
  });

  it('keeps the review and pending counts when the offline line goes', () => {
    const notice = { online: false, pendingCount: 2, reviewCount: 0 };
    function WithCounts() {
      const n = useOfflineNotice(false);
      return <SyncStatus status={notice} offlineNotice={n} />;
    }
    render(<WithCounts />);

    act(() => vi.advanceTimersByTime(OFFLINE_NOTICE_MS));

    expect(visible()).toBe(true);
    expect(screen.getByRole('status')).toHaveTextContent(
      '2 changes waiting to sync',
    );
    expect(screen.getByRole('status')).not.toHaveTextContent('offline');
    expect(document.getElementById('offline-notice')).toHaveClass(
      'sync-status__offline--away',
    );
  });
});
