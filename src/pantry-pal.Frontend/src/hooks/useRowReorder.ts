import { useState } from 'react';
import {
  planRowDrop,
  planRowStep,
  type MoveDirection,
  type Movable,
  type RowMove,
} from '../services/ordering';

interface Messages<Row> {
  /** The announcement once `row` sits at `place` of `count`. */
  readonly moved: (row: Row, place: number, count: number) => string;
  readonly failed: (row: Row) => string;
}

/**
 * Moves rows of one screen within their favourite group by step (Move up / Move down) or by dropping one row
 * on another, and keeps the polite announcement of the new place and the failure notice.
 * `rows` are in display order (favourites first); `save` persists a row's new position key.
 */
export function useRowReorder<Row extends Movable>(
  rows: readonly Row[],
  save: (id: string, position: string) => Promise<unknown>,
  messages: Messages<Row>,
) {
  const [status, setStatus] = useState('');
  const [failure, setFailure] = useState('');

  const apply = async (row: Row | undefined, move: RowMove | null) => {
    if (!row || !move) return false;
    setStatus('');
    setFailure('');
    try {
      await save(row.id, move.position);
    } catch {
      setFailure(messages.failed(row));
      return false;
    }
    setStatus(messages.moved(row, move.place, rows.length));
    return true;
  };

  return {
    status,
    failure,
    canStep: (row: Row, direction: MoveDirection) =>
      planRowStep(rows, row.id, direction) !== null,
    /** Resolves to whether the row moved. */
    step: (row: Row, direction: MoveDirection) =>
      apply(row, planRowStep(rows, row.id, direction)),
    drop: (sourceId: string, targetId: string) =>
      apply(
        rows.find((row) => row.id === sourceId),
        planRowDrop(rows, sourceId, targetId),
      ),
  };
}
