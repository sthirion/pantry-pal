import { act, fireEvent, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEVICE_PREFERENCES_KEY,
  reloadDevicePreferences,
  setScannerEnabled,
} from '../services/devicePreferences';
import { HINT_DURATION_MS, ScannerButton } from './ScannerButton';

vi.mock('./ScanSession', () => ({
  ScanSession: ({
    listId,
    onClose,
  }: {
    listId: string | null;
    onClose: () => void;
  }) => (
    <div data-testid="scan-session" data-list={listId ?? ''}>
      <button type="button" onClick={onClose}>
        Close scanner
      </button>
    </div>
  ),
}));

const getUserMedia = vi.fn();

function Where() {
  return <p data-testid="where">{useLocation().pathname}</p>;
}

// Testing Library waits on a real timer after user-event calls, so tests that fake timers use fireEvent instead.
function setup(path = '/lists') {
  render(
    <MemoryRouter initialEntries={[path]}>
      <ScannerButton />
      <Where />
    </MemoryRouter>,
  );
  return screen.getByRole('button', { name: 'Scan a product' });
}

const hints = () => screen.queryAllByTestId('scanner-hint');
const advance = (ms: number) =>
  act(() => {
    vi.advanceTimersByTime(ms);
  });

beforeEach(() => {
  localStorage.clear();
  reloadDevicePreferences();
  getUserMedia.mockReset();
  Object.defineProperty(navigator, 'mediaDevices', {
    configurable: true,
    value: { getUserMedia },
  });
});
afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('ScannerButton when the scanner is off', () => {
  it('is greyed with aria-disabled, stays focusable, and has an accessible name', () => {
    const button = setup();

    expect(button).toHaveAttribute('aria-disabled', 'true');
    expect(button).not.toBeDisabled();
    button.focus();
    expect(button).toHaveFocus();
    expect(hints()).toHaveLength(0);
  });

  it('shows nothing when it is only hovered or focused', () => {
    const button = setup();

    fireEvent.mouseEnter(button);
    act(() => button.focus());

    expect(hints()).toHaveLength(0);
  });

  it('explains where to enable it in a status region, with a link, and never opens the camera', () => {
    const button = setup();

    fireEvent.click(button);

    const hint = screen.getByTestId('scanner-hint');
    expect(screen.getByRole('status')).toContainElement(hint);
    expect(hint).toHaveTextContent('The scanner can be enabled in settings.');
    expect(
      screen.getByRole('link', { name: 'Open scanner settings' }),
    ).toHaveAttribute('href', '/settings/scanner');
    expect(screen.queryByTestId('scan-session')).not.toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it.each([
    ['Enter', '{Enter}'],
    ['Space', ' '],
  ])('shows the message when activated with %s', async (_name, keys) => {
    const user = userEvent.setup();
    const button = setup();
    button.focus();

    await user.keyboard(keys);

    expect(hints()).toHaveLength(1);
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('does not stack a second message when activated again', () => {
    const button = setup();

    fireEvent.click(button);
    fireEvent.click(button);

    expect(hints()).toHaveLength(1);
  });

  it('closes after 5 seconds and not before', () => {
    vi.useFakeTimers();
    const button = setup();
    fireEvent.click(button);

    advance(HINT_DURATION_MS - 1);
    expect(hints()).toHaveLength(1);
    advance(1);

    expect(hints()).toHaveLength(0);
  });

  it('pauses while hovered and restarts a full 5 seconds after leaving', () => {
    vi.useFakeTimers();
    const button = setup();
    fireEvent.click(button);
    advance(3000);

    fireEvent.mouseEnter(screen.getByTestId('scanner-hint'));
    advance(10_000);
    expect(hints()).toHaveLength(1);

    fireEvent.mouseLeave(screen.getByTestId('scanner-hint'));
    advance(HINT_DURATION_MS - 1);
    expect(hints()).toHaveLength(1);
    advance(1);
    expect(hints()).toHaveLength(0);
  });

  it('pauses while keyboard focus is inside the message and restarts after it leaves', () => {
    vi.useFakeTimers();
    const button = setup();
    fireEvent.click(button);
    const link = screen.getByRole('link');

    act(() => link.focus());
    advance(20_000);
    expect(hints()).toHaveLength(1);

    act(() => button.focus());
    advance(HINT_DURATION_MS - 1);
    expect(hints()).toHaveLength(1);
    advance(1);
    expect(hints()).toHaveLength(0);
  });

  it('closes at once on Escape and returns focus to the icon', () => {
    const button = setup();
    fireEvent.click(button);
    act(() => screen.getByRole('link').focus());

    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: 'Escape',
    });

    expect(hints()).toHaveLength(0);
    expect(button).toHaveFocus();
  });

  it('follows the link to Settings > Scanner and closes the message', () => {
    const button = setup();
    fireEvent.click(button);

    fireEvent.click(
      screen.getByRole('link', { name: 'Open scanner settings' }),
    );

    expect(screen.getByTestId('where')).toHaveTextContent('/settings/scanner');
    expect(hints()).toHaveLength(0);
  });

  it('shows no raw translation key', () => {
    const button = setup();
    fireEvent.click(button);

    expect(screen.getByTestId('scanner-hint').textContent).not.toMatch(
      /scanner\./,
    );
  });
});

describe('ScannerButton when the scanner is on', () => {
  beforeEach(() => {
    setScannerEnabled(true);
  });

  it('is active and opens the scanner without a message', () => {
    const button = setup();

    expect(button).toHaveAttribute('aria-disabled', 'false');
    fireEvent.click(button);

    expect(screen.getByTestId('scan-session')).toBeInTheDocument();
    expect(hints()).toHaveLength(0);
  });

  it('passes the open list to the scanner', () => {
    fireEvent.click(setup('/lists/abc'));

    expect(screen.getByTestId('scan-session')).toHaveAttribute(
      'data-list',
      'abc',
    );
  });

  it('passes no list on a screen that is not a list', () => {
    fireEvent.click(setup('/manage-items'));

    expect(screen.getByTestId('scan-session')).toHaveAttribute('data-list', '');
  });

  it('closes the scanner when it asks to close', () => {
    fireEvent.click(setup());

    fireEvent.click(screen.getByRole('button', { name: 'Close scanner' }));

    expect(screen.queryByTestId('scan-session')).not.toBeInTheDocument();
  });

  it('closes an open scanner when the setting is turned off elsewhere, and then explains instead of scanning', () => {
    const button = setup();
    fireEvent.click(button);
    expect(screen.getByTestId('scan-session')).toBeInTheDocument();

    act(() => {
      localStorage.setItem(
        DEVICE_PREFERENCES_KEY,
        JSON.stringify({ scannerEnabled: false }),
      );
      window.dispatchEvent(
        new StorageEvent('storage', { key: DEVICE_PREFERENCES_KEY }),
      );
    });

    expect(screen.queryByTestId('scan-session')).not.toBeInTheDocument();
    expect(button).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(button);
    expect(hints()).toHaveLength(1);
    expect(screen.queryByTestId('scan-session')).not.toBeInTheDocument();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('becomes active without a reload when the setting is turned on', () => {
    act(() => {
      setScannerEnabled(false);
    });
    const button = setup();
    fireEvent.click(button);
    expect(hints()).toHaveLength(1);

    act(() => {
      setScannerEnabled(true);
    });

    expect(button).toHaveAttribute('aria-disabled', 'false');
    expect(hints()).toHaveLength(0);
  });
});
