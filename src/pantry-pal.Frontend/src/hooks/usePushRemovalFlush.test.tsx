import 'fake-indexeddb/auto';
import { renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { notificationService } from '../services/notificationService';
import { queuePushRemoval } from '../services/pendingPushRemoval';
import { usePushRemovalFlush } from './usePushRemovalFlush';

const KEY = 'pantry-pal.pendingPushRemovals';

let remove: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  localStorage.clear();
  remove = vi
    .spyOn(notificationService, 'removeSubscription')
    .mockResolvedValue(undefined);
});
afterEach(() => {
  vi.restoreAllMocks();
});

describe('usePushRemovalFlush', () => {
  it('sends a removal queued earlier when the app opens', async () => {
    queuePushRemoval('https://push.example/a');

    renderHook(() => usePushRemovalFlush());

    await vi.waitFor(() =>
      expect(remove).toHaveBeenCalledWith('https://push.example/a'),
    );
    await vi.waitFor(() => expect(localStorage.getItem(KEY)).toBeNull());
  });

  it('sends nothing when nothing is queued', () => {
    renderHook(() => usePushRemovalFlush());

    expect(remove).not.toHaveBeenCalled();
  });

  it('waits while the browser is offline and sends when it comes back online', async () => {
    const online = vi.spyOn(navigator, 'onLine', 'get').mockReturnValue(false);
    queuePushRemoval('https://push.example/a');
    renderHook(() => usePushRemovalFlush());
    expect(remove).not.toHaveBeenCalled();

    online.mockReturnValue(true);
    window.dispatchEvent(new Event('online'));

    await vi.waitFor(() =>
      expect(remove).toHaveBeenCalledWith('https://push.example/a'),
    );
  });

  it('stops listening for the browser coming back online after unmount', () => {
    const { unmount } = renderHook(() => usePushRemovalFlush());
    unmount();
    queuePushRemoval('https://push.example/a');

    window.dispatchEvent(new Event('online'));

    expect(remove).not.toHaveBeenCalled();
  });
});
