import { createRef } from 'react';
import { act, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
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
