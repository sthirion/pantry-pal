import { describe, expect, it } from 'vitest';
import {
  isPositionKey,
  MAX_POSITION_LENGTH,
  positionKeys,
} from '@pantry-pal/shared';
import { planPlacement, sortMembers, winsMove } from './position-rules.js';
import type { MoveRegister, PositionedMember } from './position-rules.js';

const member = (id: string, position: string | null): PositionedMember => ({
  id,
  position,
});

/** Applies a plan to a group and returns the member ids in final key order. */
function finalOrder(
  others: PositionedMember[],
  selfId: string,
  plan: Map<string, string>,
): string[] {
  const keyed = [...others, member(selfId, null)].map((m) =>
    member(m.id, plan.get(m.id) ?? m.position),
  );
  return sortMembers(keyed).map((m) => m.id);
}

describe('sortMembers', () => {
  it('orders by key and puts members without a key last', () => {
    const sorted = sortMembers([
      member('c', null),
      member('b', 'W'),
      member('a', 'V'),
    ]);
    expect(sorted.map((m) => m.id)).toEqual(['a', 'b', 'c']);
  });

  it('orders equal and missing keys by id and does not mutate the input', () => {
    const input = [
      member('z', 'V'),
      member('b', null),
      member('a', 'V'),
      member('a2', null),
    ];
    const sorted = sortMembers(input);
    expect(sorted.map((m) => m.id)).toEqual(['a', 'z', 'a2', 'b']);
    expect(input.map((m) => m.id)).toEqual(['z', 'b', 'a', 'a2']);
  });
});

describe('winsMove', () => {
  const stored = (movedAt: number | null, revision: string | null = 'r-5') =>
    ({ movedAt, revision }) satisfies MoveRegister;

  it('wins when nothing was stored yet', () => {
    expect(winsMove(stored(null, null), { movedAt: 1, revision: 'r-1' })).toBe(
      true,
    );
  });

  it('wins with a later action time even from a lower revision', () => {
    expect(winsMove(stored(1000), { movedAt: 1001, revision: 'r-0' })).toBe(
      true,
    );
  });

  it('loses with an earlier action time even from a higher revision', () => {
    expect(winsMove(stored(1000), { movedAt: 999, revision: 'r-9' })).toBe(
      false,
    );
  });

  it('breaks an equal action time by the higher revision', () => {
    expect(winsMove(stored(1000), { movedAt: 1000, revision: 'r-6' })).toBe(
      true,
    );
    expect(winsMove(stored(1000), { movedAt: 1000, revision: 'r-4' })).toBe(
      false,
    );
  });

  it('loses against its own revision at an equal time', () => {
    expect(winsMove(stored(1000), { movedAt: 1000, revision: 'r-5' })).toBe(
      false,
    );
  });

  it('beats an absent revision at an equal time', () => {
    expect(
      winsMove(stored(1000, null), { movedAt: 1000, revision: 'r-1' }),
    ).toBe(true);
  });

  it.each([
    [
      'a later time',
      { movedAt: 2000, revision: 'a' },
      { movedAt: 1000, revision: 'b' },
    ],
    [
      'an equal time',
      { movedAt: 1000, revision: 'b' },
      { movedAt: 1000, revision: 'a' },
    ],
  ])(
    'converges on %s whichever move arrives first',
    (_label, winner, loser) => {
      const settle = (first: typeof winner, second: typeof winner) => {
        let register: MoveRegister = { movedAt: null, revision: null };
        for (const move of [first, second]) {
          if (winsMove(register, move)) register = { ...move };
        }
        return register;
      };
      expect(settle(winner, loser)).toEqual(winner);
      expect(settle(loser, winner)).toEqual(winner);
    },
  );
});

describe('planPlacement', () => {
  const group = [member('a', 'F'), member('b', 'V'), member('c', 'k')];

  it('writes one key for the new member when the group is healthy', () => {
    const end = planPlacement(group, 'n', { kind: 'end' });
    const top = planPlacement(group, 'n', { kind: 'top' });
    expect([...end.keys()]).toEqual(['n']);
    expect(end.get('n')! > 'k').toBe(true);
    expect([...top.keys()]).toEqual(['n']);
    expect(top.get('n')! < 'F').toBe(true);
  });

  it('places the first member of an empty group', () => {
    const plan = planPlacement([], 'n', { kind: 'end' });
    expect(isPositionKey(plan.get('n')!)).toBe(true);
    expect(planPlacement([], 'n', { kind: 'top' }).size).toBe(1);
  });

  it('honours a usable free key from the device without touching others', () => {
    const plan = planPlacement(group, 'n', { kind: 'key', key: 'W' });
    expect(plan).toEqual(new Map([['n', 'W']]));
    expect(finalOrder(group, 'n', plan)).toEqual(['a', 'b', 'n', 'c']);
  });

  it('rebalances the group when the device key is already taken', () => {
    const plan = planPlacement(group, 'n', { kind: 'key', key: 'V' });
    expect(finalOrder(group, 'n', plan)).toEqual(['a', 'n', 'b', 'c']);
    expect(plan.has('n')).toBe(true);
    const keys = finalOrder(group, 'n', plan).map(
      (id) => plan.get(id) ?? group.find((m) => m.id === id)!.position!,
    );
    expect(new Set(keys).size).toBe(4);
    expect(keys).toEqual([...keys].sort());
  });

  it('rebalances when the device key is longer than the maximum', () => {
    const key = 'V'.repeat(MAX_POSITION_LENGTH + 1);
    const plan = planPlacement(group, 'n', { kind: 'key', key });
    expect(plan.get('n')).not.toBe(key);
    expect(finalOrder(group, 'n', plan)).toEqual(['a', 'b', 'n', 'c']);
  });

  it('rebalances when the device key is not a valid key', () => {
    const plan = planPlacement(group, 'n', { kind: 'key', key: 'V0' });
    expect(plan.get('n')).toBeDefined();
    expect(isPositionKey(plan.get('n')!)).toBe(true);
  });

  it('honours a usable device key that sorts after every other key', () => {
    const plan = planPlacement(group, 'n', { kind: 'key', key: 'zz' });
    expect(plan).toEqual(new Map([['n', 'zz']]));
    expect(finalOrder(group, 'n', plan)).toEqual(['a', 'b', 'c', 'n']);
  });

  it('rebalances duplicate keys by id and keeps every member', () => {
    const others = [member('b', 'V'), member('a', 'V')];
    const plan = planPlacement(others, 'n', { kind: 'end' });
    expect(finalOrder(others, 'n', plan)).toEqual(['a', 'b', 'n']);
    expect(plan).toEqual(
      new Map(positionKeys(3).map((key, i) => [['a', 'b', 'n'][i]!, key])),
    );
  });

  it('rebalances keys that are missing, putting keyless entries after keyed ones', () => {
    const others = [member('x', null), member('a', 'V'), member('y', null)];
    const plan = planPlacement(others, 'n', { kind: 'top' });
    expect(finalOrder(others, 'n', plan)).toEqual(['n', 'a', 'x', 'y']);
  });

  it('lands a device key before entries that have no key, after the keyed ones below it', () => {
    const others = [member('x', null), member('a', 'V'), member('y', null)];
    const plan = planPlacement(others, 'n', { kind: 'key', key: 'Z' });
    expect(finalOrder(others, 'n', plan)).toEqual(['a', 'n', 'x', 'y']);
    const onlyKeyless = [member('x', null), member('y', null)];
    const alone = planPlacement(onlyKeyless, 'n', { kind: 'key', key: 'V' });
    expect(finalOrder(onlyKeyless, 'n', alone)).toEqual(['n', 'x', 'y']);
  });

  it('rebalances over-long and invalid keys', () => {
    const long = member('a', 'V'.repeat(MAX_POSITION_LENGTH + 1));
    const invalid = member('b', 'V0');
    const plan = planPlacement([long, invalid], 'n', { kind: 'end' });
    // Without a usable key the order falls back to string order: 'V0' sorts before the long key.
    expect(finalOrder([long, invalid], 'n', plan)).toEqual(['b', 'a', 'n']);
    for (const key of plan.values()) {
      expect(isPositionKey(key)).toBe(true);
      expect(key.length).toBeLessThanOrEqual(MAX_POSITION_LENGTH);
    }
  });

  it('returns only the members whose key changes plus the new one', () => {
    const others = [member('a', '0V'), member('b', '1V'), member('c', '1V')];
    const plan = planPlacement(others, 'n', { kind: 'end' });
    // The rebalanced keys are 0V, 1V, 2V, 3V: a and b already hold theirs.
    expect(plan).toEqual(
      new Map([
        ['c', '2V'],
        ['n', '3V'],
      ]),
    );
  });

  it('is deterministic whatever order the group is read in', () => {
    const others = [member('b', 'V'), member('a', 'V'), member('c', null)];
    const forward = planPlacement(others, 'n', { kind: 'top' });
    const reversed = planPlacement([...others].reverse(), 'n', { kind: 'top' });
    expect([...forward].sort()).toEqual([...reversed].sort());
  });

  it('never loses or duplicates a member when rebalancing', () => {
    const others = Array.from({ length: 70 }, (_, i) =>
      member(`m${String(i).padStart(2, '0')}`, 'V'),
    );
    const plan = planPlacement(others, 'n', { kind: 'top' });
    const order = finalOrder(others, 'n', plan);
    expect(order).toHaveLength(71);
    expect(new Set(order).size).toBe(71);
    expect(order[0]).toBe('n');
    const keys = order.map(
      (id) => plan.get(id) ?? others.find((m) => m.id === id)!.position!,
    );
    expect(new Set(keys).size).toBe(71);
  });
});
