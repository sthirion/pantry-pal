import {
  act,
  createEvent,
  fireEvent,
  render,
  screen,
} from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { dragData as transfer } from '../test/dragData';
import { HOLD_MS, HOLD_TOLERANCE_PX, useRowDrag } from './useRowDrag';

interface RowProps {
  readonly id: string;
  readonly favorite?: boolean;
  readonly enabled?: boolean;
  readonly onDrop: (sourceId: string, targetId: string) => void;
  readonly onClick?: () => void;
}

function Row({
  id,
  favorite = false,
  enabled = true,
  onDrop,
  onClick,
}: RowProps) {
  const { rowProps, handleRef, dragging } = useRowDrag<HTMLButtonElement>({
    id,
    kind: 'item',
    favorite,
    enabled,
    onDrop,
  });
  return (
    <li
      {...rowProps}
      data-testid={`row-${id}`}
      className={dragging ? 'dragging' : ''}
    >
      <button type="button" ref={handleRef} onClick={onClick}>
        {id}
      </button>
    </li>
  );
}

const setup = (over: Partial<RowProps> = {}) => {
  const onDrop = vi.fn();
  const onClick = vi.fn();
  render(
    <ul>
      <Row id="a" onDrop={onDrop} onClick={onClick} {...over} />
      <Row id="b" onDrop={onDrop} />
      <Row id="fav" favorite onDrop={onDrop} />
    </ul>,
  );
  return {
    onDrop,
    onClick,
    handle: screen.getByRole('button', { name: 'a' }),
    rowA: screen.getByTestId('row-a'),
  };
};

type TouchType = 'touchstart' | 'touchmove' | 'touchend' | 'touchcancel';

// jsdom has no Touch; the hook only reads clientX/clientY from the touch lists.
const touch = (el: Element, type: TouchType, ...points: [number, number][]) => {
  const event = new Event(type, { bubbles: true, cancelable: true });
  const list = points.map(([clientX, clientY]) => ({ clientX, clientY }));
  const ending = type === 'touchend' || type === 'touchcancel';
  Object.assign(event, {
    touches: ending ? [] : list,
    changedTouches: list,
  });
  act(() => {
    el.dispatchEvent(event);
  });
  return event;
};

const wait = (ms: number) => act(() => vi.advanceTimersByTime(ms));

const pointAt = (el: Element | null) =>
  Object.defineProperty(document, 'elementFromPoint', {
    configurable: true,
    value: () => el,
  });

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  Reflect.deleteProperty(document, 'elementFromPoint');
});

describe('useRowDrag touch hold', () => {
  it('drags the ghost of the whole row at the pointer offset when the browser can', () => {
    render(<Row id="a" onDrop={vi.fn()} />);
    const row = screen.getByTestId('row-a');
    vi.spyOn(row, 'getBoundingClientRect').mockReturnValue({
      left: 10,
      top: 20,
    } as DOMRect);
    const setDragImage = vi.fn();

    const event = createEvent.dragStart(row, {
      dataTransfer: { ...transfer(), setDragImage },
    });
    Object.defineProperties(event, {
      clientX: { value: 25 },
      clientY: { value: 32 },
    });
    fireEvent(row, event);

    expect(setDragImage).toHaveBeenCalledWith(row, 15, 12);
  });
  it('has not started dragging at 499 ms', () => {
    const { handle, rowA } = setup();

    touch(handle, 'touchstart', [20, 20]);
    wait(HOLD_MS - 1);

    expect(rowA).not.toHaveClass('dragging');
  });

  it('starts dragging at 500 ms', () => {
    const { handle, rowA } = setup();

    touch(handle, 'touchstart', [20, 20]);
    wait(HOLD_MS);

    expect(rowA).toHaveClass('dragging');
  });

  it('keeps a release before 500 ms as an ordinary tap that drops nothing', () => {
    const { handle, rowA, onDrop, onClick } = setup();

    touch(handle, 'touchstart', [20, 20]);
    wait(HOLD_MS - 1);
    const end = touch(handle, 'touchend', [20, 20]);
    fireEvent.click(handle);
    wait(HOLD_MS);

    expect(end.defaultPrevented).toBe(false);
    expect(onClick).toHaveBeenCalledTimes(1);
    expect(onDrop).not.toHaveBeenCalled();
    expect(rowA).not.toHaveClass('dragging');
  });

  it('still starts dragging when the finger moved exactly 10 CSS px', () => {
    const { handle, rowA } = setup();

    touch(handle, 'touchstart', [20, 20]);
    touch(handle, 'touchmove', [20 + 6, 20 + 8]);
    wait(HOLD_MS);

    expect(Math.hypot(6, 8)).toBe(HOLD_TOLERANCE_PX);
    expect(rowA).toHaveClass('dragging');
  });

  it.each([
    ['sideways', [31, 20]],
    ['down', [20, 31]],
    ['diagonally', [28, 28]],
  ] as const)(
    'cancels the drag and leaves scrolling alone after moving more than 10 px %s',
    (_c, [x, y]) => {
      const { handle, rowA, onDrop } = setup();

      touch(handle, 'touchstart', [20, 20]);
      const move = touch(handle, 'touchmove', [x, y]);
      wait(HOLD_MS);
      touch(handle, 'touchend', [x, y]);

      expect(move.defaultPrevented).toBe(false);
      expect(rowA).not.toHaveClass('dragging');
      expect(onDrop).not.toHaveBeenCalled();
    },
  );

  it('measures the movement from where the touch started, not from the last move', () => {
    const { handle, rowA } = setup();

    touch(handle, 'touchstart', [20, 20]);
    touch(handle, 'touchmove', [26, 20]);
    touch(handle, 'touchmove', [32, 20]);
    wait(HOLD_MS);

    expect(rowA).not.toHaveClass('dragging');
  });

  it('cancels when a second finger lands during the hold', () => {
    const { handle, rowA } = setup();

    touch(handle, 'touchstart', [20, 20]);
    touch(handle, 'touchstart', [20, 20], [60, 60]);
    wait(HOLD_MS);

    expect(rowA).not.toHaveClass('dragging');
  });

  it('stops page scrolling once the drag is active', () => {
    const { handle } = setup();

    touch(handle, 'touchstart', [20, 20]);
    wait(HOLD_MS);
    const move = touch(handle, 'touchmove', [20, 90]);

    expect(move.defaultPrevented).toBe(true);
  });

  it('drops on the row under the finger and suppresses the synthesized click', () => {
    const { handle, onDrop, onClick, rowA } = setup();
    pointAt(screen.getByRole('button', { name: 'b' }));

    touch(handle, 'touchstart', [20, 20]);
    wait(HOLD_MS);
    touch(handle, 'touchmove', [20, 90]);
    const end = touch(handle, 'touchend', [20, 90]);
    fireEvent.click(handle);

    expect(onDrop).toHaveBeenCalledExactlyOnceWith('a', 'b');
    expect(end.defaultPrevented).toBe(true);
    expect(onClick).not.toHaveBeenCalled();
    expect(rowA).not.toHaveClass('dragging');
  });

  it('lets a later, ordinary click through once the synthesized one is gone', () => {
    const { handle, onClick } = setup();
    pointAt(screen.getByRole('button', { name: 'b' }));

    touch(handle, 'touchstart', [20, 20]);
    wait(HOLD_MS);
    touch(handle, 'touchend', [20, 90]);
    wait(1000);
    fireEvent.click(handle);

    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it('marks the row under the finger as the drop target while dragging', () => {
    const { handle } = setup();
    const rowB = screen.getByTestId('row-b');
    pointAt(screen.getByRole('button', { name: 'b' }));

    touch(handle, 'touchstart', [20, 20]);
    wait(HOLD_MS);
    touch(handle, 'touchmove', [20, 90]);
    expect(rowB).toHaveAttribute('data-drop-target', 'true');
    touch(handle, 'touchend', [20, 90]);

    expect(rowB).not.toHaveAttribute('data-drop-target');
  });

  it('writes nothing when the drag is cancelled by the system', () => {
    const { handle, rowA, onDrop } = setup();
    pointAt(screen.getByRole('button', { name: 'b' }));

    touch(handle, 'touchstart', [20, 20]);
    wait(HOLD_MS);
    touch(handle, 'touchmove', [20, 90]);
    touch(handle, 'touchcancel', [20, 90]);

    expect(onDrop).not.toHaveBeenCalled();
    expect(rowA).not.toHaveClass('dragging');
    expect(screen.getByTestId('row-b')).not.toHaveAttribute('data-drop-target');
  });

  it.each([
    ['a favourite row from a non-favourite one', 'fav'],
    ['nothing', null],
    ['the row itself', 'a'],
  ])('drops nothing when released over %s', (_c, name) => {
    const { handle, onDrop } = setup();
    pointAt(name ? screen.getByRole('button', { name }) : null);

    touch(handle, 'touchstart', [20, 20]);
    wait(HOLD_MS);
    touch(handle, 'touchend', [20, 90]);

    expect(onDrop).not.toHaveBeenCalled();
  });

  it('does not start a drag while disabled', () => {
    const { handle, rowA } = setup({ enabled: false });

    touch(handle, 'touchstart', [20, 20]);
    wait(HOLD_MS);

    expect(rowA).not.toHaveClass('dragging');
    expect(rowA).not.toHaveAttribute('draggable');
  });

  it('keeps the context menu from opening during a hold but not otherwise', () => {
    const { handle } = setup();

    const idle = new Event('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      handle.dispatchEvent(idle);
    });
    touch(handle, 'touchstart', [20, 20]);
    const held = new Event('contextmenu', { bubbles: true, cancelable: true });
    act(() => {
      handle.dispatchEvent(held);
    });

    expect(idle.defaultPrevented).toBe(false);
    expect(held.defaultPrevented).toBe(true);
  });
});

describe('useRowDrag native drag and drop', () => {
  it('makes an enabled row draggable', () => {
    const { rowA } = setup();

    expect(rowA).toHaveAttribute('draggable', 'true');
  });

  it('drops one row on another of the same group', () => {
    const { rowA, onDrop } = setup();
    const rowB = screen.getByTestId('row-b');
    const data = transfer();

    fireEvent.dragStart(rowA, { dataTransfer: data });
    expect(rowA).toHaveClass('dragging');
    const over = fireEvent.dragOver(rowB, { dataTransfer: data });
    expect(rowB).toHaveAttribute('data-drop-target', 'true');
    fireEvent.drop(rowB, { dataTransfer: data });
    fireEvent.dragEnd(rowA, { dataTransfer: data });

    expect(over).toBe(false);
    expect(onDrop).toHaveBeenCalledExactlyOnceWith('a', 'b');
    expect(rowB).not.toHaveAttribute('data-drop-target');
    expect(rowA).not.toHaveClass('dragging');
  });

  it('does not accept a row from the other favourite group', () => {
    const { rowA, onDrop } = setup();
    const fav = screen.getByTestId('row-fav');
    const data = transfer();

    fireEvent.dragStart(rowA, { dataTransfer: data });
    const over = fireEvent.dragOver(fav, { dataTransfer: data });
    fireEvent.drop(fav, { dataTransfer: data });

    expect(over).toBe(true);
    expect(fav).not.toHaveAttribute('data-drop-target');
    expect(onDrop).not.toHaveBeenCalled();
  });

  it('ignores a drop of the row on itself', () => {
    const { rowA, onDrop } = setup();
    const data = transfer();

    fireEvent.dragStart(rowA, { dataTransfer: data });
    fireEvent.drop(rowA, { dataTransfer: data });

    expect(onDrop).not.toHaveBeenCalled();
  });

  it('clears the drop mark when the drag leaves the row', () => {
    const { rowA } = setup();
    const rowB = screen.getByTestId('row-b');
    const data = transfer();

    fireEvent.dragStart(rowA, { dataTransfer: data });
    fireEvent.dragOver(rowB, { dataTransfer: data });
    fireEvent.dragLeave(rowB, { dataTransfer: data });

    expect(rowB).not.toHaveAttribute('data-drop-target');
  });

  it('keeps the browser from starting its own drag during a touch hold', () => {
    const { handle, rowA } = setup();
    const data = transfer();

    touch(handle, 'touchstart', [20, 20]);
    const started = fireEvent.dragStart(rowA, { dataTransfer: data });

    expect(started).toBe(false);
    expect(rowA).not.toHaveClass('dragging');
  });
});
