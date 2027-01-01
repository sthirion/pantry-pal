/**
 * Functions that run inside the page. Playwright sends their source text, so none of them may
 * use anything declared outside its own body.
 */

// Only the browser APIs used here. The `DOM` lib would change how the API sources in this
// program type-check, so it is not loaded.
interface PageElement {
  textContent: string | null;
  querySelector: (selector: string) => PageElement | null;
}
interface PageRequest<T> {
  result: T;
  error: Error | null;
  onsuccess: (() => void) | null;
  onerror: (() => void) | null;
  onblocked: (() => void) | null;
}
interface PageDatabase {
  close: () => void;
  transaction: (
    store: string,
    mode: 'readonly',
  ) => { objectStore: (name: string) => { count: () => PageRequest<number> } };
}
declare const window: {
  addEventListener: (
    type: string,
    listener: () => void,
    options: { capture?: boolean; once: boolean },
  ) => void;
  setTimeout: (callback: () => void, ms: number) => number;
  clearTimeout: (timer: number) => void;
};
declare const document: {
  querySelectorAll: (selector: string) => Iterable<PageElement>;
};
declare const indexedDB: {
  open: (name: string) => PageRequest<PageDatabase>;
  deleteDatabase: (name: string) => PageRequest<unknown>;
};
declare const navigator: {
  serviceWorker: { ready: Promise<unknown>; controller: object | null };
};
declare const requestAnimationFrame: (callback: () => void) => void;
declare const MutationObserver: new (callback: () => void) => {
  observe: (target: object, options: Record<string, boolean>) => void;
  disconnect: () => void;
};
declare const MessageChannel: new () => {
  port1: { onmessage: (() => void) | null };
  port2: { postMessage: (message: null) => void };
};
declare const PerformanceObserver: new (callback: () => void) => {
  observe: (options: { type: 'longtask' }) => void;
  disconnect: () => void;
};

export interface EndCondition {
  /** The elements that must be present, and how many of them. */
  selector: string;
  count: number;
  /** Each list row must also show this name with this number of remaining items. */
  listCounts?: Record<string, number>;
  /** One of the elements must have this text, ignoring case. */
  text?: string;
  /** Timing starts at the first event of this type; without it, at the start of the navigation. */
  startEvent?: 'pointerdown' | 'keydown';
}

export interface BenchWindow {
  __benchElapsed?: number;
}

/** Sets `__benchElapsed` at the first painted frame after the condition holds. */
export function watchForEnd(condition: EndCondition): void {
  const target = window as unknown as BenchWindow;
  delete target.__benchElapsed;
  let started: number | undefined = condition.startEvent ? undefined : 0;
  let done = false;

  const holds = () => {
    const elements = [...document.querySelectorAll(condition.selector)];
    if (elements.length !== condition.count) return false;
    const { text, listCounts } = condition;
    if (
      text !== undefined &&
      !elements.some(
        (element) => element.textContent?.toLowerCase() === text.toLowerCase(),
      )
    ) {
      return false;
    }
    return (
      listCounts === undefined ||
      elements.every((row) => {
        const name = row.querySelector('.list-row__name')?.textContent ?? '';
        const shown = row.querySelector('.count-pill')?.textContent ?? '0';
        return listCounts[name] === Number(shown);
      })
    );
  };

  const observer = new MutationObserver(() => check());
  function check() {
    if (done || started === undefined || !holds()) return;
    done = true;
    observer.disconnect();
    const start = started;
    // The animation frame runs before the paint; the message is handled right after it.
    requestAnimationFrame(() => {
      const channel = new MessageChannel();
      channel.port1.onmessage = () => {
        target.__benchElapsed = performance.now() - start;
      };
      channel.port2.postMessage(null);
    });
  }

  if (condition.startEvent) {
    window.addEventListener(
      condition.startEvent,
      () => {
        started = performance.now();
      },
      { capture: true, once: true },
    );
  }
  observer.observe(document, {
    subtree: true,
    childList: true,
    characterData: true,
    attributes: true,
  });
  check();
}

/** Times from the `online` event until the outbox, read every `pollMs`, is empty. */
export function watchOutboxAfterReconnect(pollMs: number): void {
  const target = window as unknown as BenchWindow;
  delete target.__benchElapsed;
  window.addEventListener(
    'online',
    () => {
      const started = performance.now();
      const open = indexedDB.open('pantry-pal');
      open.onsuccess = () => {
        const database = open.result;
        const poll = () => {
          const count = database
            .transaction('outbox', 'readonly')
            .objectStore('outbox')
            .count();
          count.onsuccess = () => {
            if (count.result > 0) {
              window.setTimeout(poll, pollMs);
              return;
            }
            database.close();
            requestAnimationFrame(() => {
              const channel = new MessageChannel();
              channel.port1.onmessage = () => {
                target.__benchElapsed = performance.now() - started;
              };
              channel.port2.postMessage(null);
            });
          };
        };
        poll();
      };
    },
    { once: true },
  );
}

/** Resolves once nothing changed the DOM and no long task ran for `quietMs`. */
export function waitForQuiet(quietMs: number): Promise<void> {
  return new Promise((resolve) => {
    let timer = 0;
    const arm = () => {
      window.clearTimeout(timer);
      timer = window.setTimeout(() => {
        mutations.disconnect();
        tasks.disconnect();
        resolve();
      }, quietMs);
    };
    const mutations = new MutationObserver(arm);
    const tasks = new PerformanceObserver(arm);
    mutations.observe(document, {
      subtree: true,
      childList: true,
      characterData: true,
      attributes: true,
    });
    tasks.observe({ type: 'longtask' });
    arm();
  });
}

/** Number of rows in one of the app's IndexedDB stores. */
export function storeCount(store: string): Promise<number> {
  return new Promise((resolve, reject) => {
    const open = indexedDB.open('pantry-pal');
    open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const database = open.result;
      const count = database
        .transaction(store, 'readonly')
        .objectStore(store)
        .count();
      count.onsuccess = () => {
        database.close();
        resolve(count.result);
      };
      count.onerror = () => reject(count.error);
    };
  });
}

export async function serviceWorkerReady(): Promise<void> {
  await navigator.serviceWorker.ready;
}

export function serviceWorkerControls(): boolean {
  return !!navigator.serviceWorker.controller;
}

/** Removes all local data. Call from a page of the origin that does not run the app. */
export function deleteLocalData(): Promise<void> {
  return new Promise((resolve, reject) => {
    const request = indexedDB.deleteDatabase('pantry-pal');
    request.onsuccess = () => resolve();
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('The local data is in use.'));
  });
}
