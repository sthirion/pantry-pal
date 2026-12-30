import 'fake-indexeddb/auto';
import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import axe from 'axe-core';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { syncEngine } from '../services/sync-engine';
import {
  clearUnreadablePull,
  reportSyncFailure,
  reportUnreadablePull,
  resetNotices,
} from '../services/syncNotices';
import { SyncAlerts } from './SyncStatus';

beforeEach(() => resetNotices());
afterEach(() => {
  resetNotices();
  vi.restoreAllMocks();
});

const renderAlerts = () =>
  render(
    <MemoryRouter>
      <SyncAlerts />
    </MemoryRouter>,
  );

const MESSAGE =
  'The server sent a response the app could not read. Your local changes are kept.';

describe('unreadable response alert', () => {
  it('is one alert with one button and takes precedence', () => {
    renderAlerts();

    act(() => {
      reportSyncFailure();
      reportUnreadablePull();
    });

    expect(screen.getByRole('alert')).toHaveTextContent(MESSAGE);
    expect(screen.getAllByRole('button')).toHaveLength(1);
    act(() => clearUnreadablePull());
    expect(screen.getByRole('alert')).toHaveTextContent(
      'Sync could not finish',
    );
  });

  it('is not remounted when the answer is unreadable again', () => {
    renderAlerts();
    act(() => reportUnreadablePull());
    const alert = screen.getByRole('alert');

    act(() => reportUnreadablePull());

    expect(screen.getByRole('alert')).toBe(alert);
  });

  it('retries from the keyboard and has no accessibility violations', async () => {
    const retry = vi.spyOn(syncEngine, 'retry').mockResolvedValue();
    const user = userEvent.setup();
    const { container } = renderAlerts();
    act(() => reportUnreadablePull());

    await user.tab();
    expect(
      screen.getByRole('button', { name: 'Try syncing again' }),
    ).toHaveFocus();
    await user.keyboard('{Enter}');

    expect(retry).toHaveBeenCalledOnce();
    expect((await axe.run(container)).violations).toEqual([]);
  });
});
