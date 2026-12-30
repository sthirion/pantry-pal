import 'fake-indexeddb/auto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from './apiClient';
import { InvalidResponseError } from './invalidResponse';
import { notificationService } from './notificationService';
import {
  clearQueuedPushRemoval,
  flushPushRemovals,
  isRetryableRemovalFailure,
  pushRemovalSnapshot,
  queuePushRemoval,
  subscribePushRemovals,
} from './pendingPushRemoval';

const KEY = 'pantry-pal.pendingPushRemovals';
const queued = () => JSON.parse(localStorage.getItem(KEY) ?? '[]') as string[];

beforeEach(() => {
  localStorage.clear();
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('queue', () => {
  it('stores an endpoint once, however often it is queued', () => {
    queuePushRemoval('https://push.example/a');
    queuePushRemoval('https://push.example/a');

    expect(queued()).toEqual(['https://push.example/a']);
  });

  it('keeps endpoints in the order they were queued', () => {
    queuePushRemoval('https://push.example/a');
    queuePushRemoval('https://push.example/b');

    expect(queued()).toEqual([
      'https://push.example/a',
      'https://push.example/b',
    ]);
  });

  it('removes one endpoint and drops the storage entry when none are left', () => {
    queuePushRemoval('https://push.example/a');
    queuePushRemoval('https://push.example/b');

    clearQueuedPushRemoval('https://push.example/a');
    expect(queued()).toEqual(['https://push.example/b']);

    clearQueuedPushRemoval('https://push.example/b');
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('ignores clearing an endpoint that is not queued', () => {
    queuePushRemoval('https://push.example/a');

    clearQueuedPushRemoval('https://push.example/zzz');

    expect(queued()).toEqual(['https://push.example/a']);
  });

  it.each([
    ['not JSON', 'oops'],
    ['not a list', '{"a":1}'],
  ])('treats stored data that is %s as an empty queue', (_label, raw) => {
    localStorage.setItem(KEY, raw);

    queuePushRemoval('https://push.example/a');

    expect(queued()).toEqual(['https://push.example/a']);
  });

  it('discards stored entries that are not endpoint strings', () => {
    localStorage.setItem(
      KEY,
      JSON.stringify(['https://push.example/a', 5, null]),
    );

    queuePushRemoval('https://push.example/b');

    expect(queued()).toEqual([
      'https://push.example/a',
      'https://push.example/b',
    ]);
  });

  it('has an empty snapshot until something is queued', () => {
    expect(pushRemovalSnapshot()).toBe('');

    queuePushRemoval('https://push.example/a');

    expect(pushRemovalSnapshot()).not.toBe('');
  });

  it('notifies subscribers of changes here and from other tabs until they unsubscribe', () => {
    const listener = vi.fn();
    const unsubscribe = subscribePushRemovals(listener);

    queuePushRemoval('https://push.example/a');
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    window.dispatchEvent(new StorageEvent('storage', { key: 'other' }));
    expect(listener).toHaveBeenCalledTimes(2);

    unsubscribe();
    queuePushRemoval('https://push.example/b');
    window.dispatchEvent(new StorageEvent('storage', { key: KEY }));
    expect(listener).toHaveBeenCalledTimes(2);
  });
});

describe('isRetryableRemovalFailure', () => {
  it.each([
    ['a network failure', new TypeError('Failed to fetch'), true],
    ['a 503', new ApiError(503), true],
    ['a 429', new ApiError(429), true],
    ['a 408', new ApiError(408), true],
    ['a 401', new ApiError(401), false],
    ['a 403', new ApiError(403), false],
    ['a 400', new ApiError(400), false],
  ])('classifies %s', (_label, error, retryable) => {
    expect(isRetryableRemovalFailure(error)).toBe(retryable);
  });
});

describe('flushPushRemovals', () => {
  it('sends each queued removal and empties the queue', async () => {
    const remove = vi
      .spyOn(notificationService, 'removeSubscription')
      .mockResolvedValue(undefined);
    queuePushRemoval('https://push.example/a');
    queuePushRemoval('https://push.example/b');

    await flushPushRemovals();

    expect(remove.mock.calls).toEqual([
      ['https://push.example/a'],
      ['https://push.example/b'],
    ]);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('does nothing when the queue is empty', async () => {
    const remove = vi.spyOn(notificationService, 'removeSubscription');

    await flushPushRemovals();

    expect(remove).not.toHaveBeenCalled();
  });

  it('keeps the removal and stops when the server cannot be reached', async () => {
    const remove = vi
      .spyOn(notificationService, 'removeSubscription')
      .mockRejectedValue(new TypeError('Failed to fetch'));
    queuePushRemoval('https://push.example/a');
    queuePushRemoval('https://push.example/b');

    await flushPushRemovals();

    expect(remove).toHaveBeenCalledOnce();
    expect(queued()).toEqual([
      'https://push.example/a',
      'https://push.example/b',
    ]);
  });

  it('keeps the removal after a temporary server failure', async () => {
    vi.spyOn(notificationService, 'removeSubscription').mockRejectedValue(
      new ApiError(503),
    );
    queuePushRemoval('https://push.example/a');

    await flushPushRemovals();

    expect(queued()).toEqual(['https://push.example/a']);
  });

  it('keeps the queue and stops when the session has expired', async () => {
    const remove = vi
      .spyOn(notificationService, 'removeSubscription')
      .mockRejectedValue(new ApiError(401));
    queuePushRemoval('https://push.example/a');
    queuePushRemoval('https://push.example/b');

    await flushPushRemovals();

    expect(remove).toHaveBeenCalledOnce();
    expect(queued()).toHaveLength(2);
  });

  it('gives up on a removal the server refuses and continues with the next', async () => {
    const remove = vi
      .spyOn(notificationService, 'removeSubscription')
      .mockRejectedValueOnce(new ApiError(403))
      .mockResolvedValueOnce(undefined);
    queuePushRemoval('https://push.example/a');
    queuePushRemoval('https://push.example/b');

    await flushPushRemovals();

    expect(remove).toHaveBeenCalledTimes(2);
    expect(localStorage.getItem(KEY)).toBeNull();
  });

  it('shares one run between overlapping calls', async () => {
    let finish: () => void = () => undefined;
    const remove = vi
      .spyOn(notificationService, 'removeSubscription')
      .mockImplementation(
        () =>
          new Promise<undefined>(
            (resolve) => (finish = () => resolve(undefined)),
          ),
      );
    queuePushRemoval('https://push.example/a');

    const first = flushPushRemovals();
    const second = flushPushRemovals();
    finish();
    await Promise.all([first, second]);

    expect(remove).toHaveBeenCalledOnce();
    expect(second).toBe(first);
  });

  it('can run again after a run has finished', async () => {
    const remove = vi
      .spyOn(notificationService, 'removeSubscription')
      .mockResolvedValue(undefined);
    queuePushRemoval('https://push.example/a');
    await flushPushRemovals();
    queuePushRemoval('https://push.example/b');

    await flushPushRemovals();

    expect(remove).toHaveBeenCalledTimes(2);
  });
});

describe('an unreadable removal answer', () => {
  it('keeps the removal queued', async () => {
    queuePushRemoval('https://push.example/a');
    vi.spyOn(notificationService, 'removeSubscription').mockRejectedValue(
      new InvalidResponseError(),
    );

    await flushPushRemovals();

    expect(queued()).toEqual(['https://push.example/a']);
  });
});
