import { useSyncExternalStore } from 'react';
import { isOnline, subscribeConnectivity } from '../services/connectivity';

/** Whether the browser has a connection and communication with the server is available. */
export function useOnline(): boolean {
  return useSyncExternalStore(subscribeConnectivity, isOnline, () => true);
}
