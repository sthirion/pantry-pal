let serverReachable = true;
const listeners = new Set<() => void>();

function notify(): void {
  listeners.forEach((listener) => listener());
}

export function reportServerReachable(reachable: boolean): void {
  if (serverReachable === reachable) return;
  serverReachable = reachable;
  notify();
}

export function isOnline(): boolean {
  return navigator.onLine && serverReachable;
}

function goOnline(): void {
  serverReachable = true;
  notify();
}

function goOffline(): void {
  serverReachable = false;
  notify();
}

export function subscribeConnectivity(listener: () => void): () => void {
  listeners.add(listener);
  if (listeners.size === 1) {
    window.addEventListener('online', goOnline);
    window.addEventListener('offline', goOffline);
  }
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) {
      window.removeEventListener('online', goOnline);
      window.removeEventListener('offline', goOffline);
    }
  };
}
