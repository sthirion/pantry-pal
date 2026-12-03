import { act, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useStuck } from './useStuck';

type Callback = (entries: Partial<IntersectionObserverEntry>[]) => void;

let callback: Callback;
let options: IntersectionObserverInit | undefined;
const disconnect = vi.fn();

beforeEach(() => {
  vi.stubGlobal(
    'IntersectionObserver',
    class {
      constructor(cb: Callback, init?: IntersectionObserverInit) {
        callback = cb;
        options = init;
      }
      observe = vi.fn();
      disconnect = disconnect;
    },
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  disconnect.mockClear();
});

function Probe() {
  const { sentinelRef, stuck } = useStuck<HTMLDivElement>();
  return (
    <div className="app-scroll" data-testid="scroller">
      <div ref={sentinelRef} />
      <p>{stuck ? 'stuck' : 'resting'}</p>
    </div>
  );
}

const report = (entry: Partial<IntersectionObserverEntry>) =>
  act(() => callback([entry]));

describe('useStuck', () => {
  it('rests while the sentinel is visible and observes inside its scroll area', () => {
    render(<Probe />);

    expect(screen.getByText('resting')).toBeInTheDocument();
    expect(options?.root).toBe(screen.getByTestId('scroller'));
  });

  it('is stuck once the sentinel has scrolled out of the top, and rests again when it returns', () => {
    render(<Probe />);

    report({
      isIntersecting: false,
      boundingClientRect: { top: -5 } as DOMRectReadOnly,
      rootBounds: { top: 0 } as DOMRectReadOnly,
    });
    expect(screen.getByText('stuck')).toBeInTheDocument();

    report({
      isIntersecting: true,
      boundingClientRect: { top: 10 } as DOMRectReadOnly,
      rootBounds: { top: 0 } as DOMRectReadOnly,
    });
    expect(screen.getByText('resting')).toBeInTheDocument();
  });

  it('is not stuck when the sentinel left through the bottom', () => {
    render(<Probe />);

    report({
      isIntersecting: false,
      boundingClientRect: { top: 900 } as DOMRectReadOnly,
      rootBounds: { top: 0 } as DOMRectReadOnly,
    });

    expect(screen.getByText('resting')).toBeInTheDocument();
  });

  it('stops observing on unmount and does nothing without IntersectionObserver', () => {
    const { unmount } = render(<Probe />);
    unmount();
    expect(disconnect).toHaveBeenCalled();

    vi.unstubAllGlobals();
    vi.stubGlobal('IntersectionObserver', undefined);
    render(<Probe />);
    expect(screen.getByText('resting')).toBeInTheDocument();
  });
});
