import 'fake-indexeddb/auto';
import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { nameKey, type ListItem } from '@pantry-pal/shared';
import { clearAllStores, db, setMeta } from '../services/db';
import { ScanSession } from './ScanSession';

const scanner = vi.hoisted(() => ({
  emit: undefined as unknown as (value: string) => void,
}));

vi.mock('./BarcodeScanner', () => ({
  BarcodeScanner: ({
    onResult,
    onClose,
    children,
  }: {
    onResult: (result: {
      value: string;
      format: null;
      source: 'manual';
    }) => void;
    onClose: () => void;
    children: React.ReactNode;
  }) => {
    scanner.emit = (value) =>
      onResult({ value, format: null, source: 'manual' });
    return (
      <div data-testid="scanner">
        <button type="button" onClick={onClose}>
          Close scanner
        </button>
        {children}
      </div>
    );
  },
}));

vi.mock('../services/sync-engine', () => ({
  syncEngine: { flush: vi.fn(async () => undefined) },
}));

const MILK_CODE = '4006381333931';
const BREAD_CODE = '96385074';
const AT = '2026-01-01T00:00:00.000Z';

const item = (
  id: string,
  name: string,
  over: Partial<ListItem> = {},
): ListItem => ({
  id,
  listId: 'l1',
  name,
  crossedOffAt: null,
  favorite: false,
  version: 1,
  itemRevision: 1,
  position: null,
  updatedAt: AT,
  deletedAt: null,
  ...over,
});
const pair = (barcode: string, name: string) =>
  db.barcodes.put({
    barcode,
    name,
    version: 1,
    updatedAt: AT,
    deletedAt: null,
  });

function setup(listId: string | null = 'l1') {
  const onClose = vi.fn();
  const view = render(<ScanSession listId={listId} onClose={onClose} />);
  return { onClose, ...view };
}

const scan = (value: string) => act(async () => scanner.emit(value));
const status = () => screen.getByTestId('scan-outcome');

beforeEach(async () => {
  await clearAllStores();
  await setMeta('householdId', 'h1');
  await db.lists.put({
    id: 'l1',
    name: 'Weekly',
    version: 1,
    updatedAt: AT,
    deletedAt: null,
  });
  vi.stubGlobal(
    'fetch',
    vi.fn(() => Promise.reject(new Error('offline'))),
  );
});

describe('ScanSession outcomes with a list open', () => {
  it('adds a paired item and confirms politely', async () => {
    await pair(MILK_CODE, 'Milk');
    setup();

    await scan(MILK_CODE);

    await waitFor(() =>
      expect(status()).toHaveTextContent('Added "Milk" to Weekly.'),
    );
    expect((await db.items.toArray()).map((row) => row.name)).toEqual(['Milk']);
  });

  it('crosses off an item that is not crossed off', async () => {
    await pair(MILK_CODE, 'Milk');
    await db.items.put(item('i1', 'Milk'));
    setup();

    await scan(MILK_CODE);

    await waitFor(() =>
      expect(status()).toHaveTextContent('Crossed off "Milk" on Weekly.'),
    );
    expect((await db.items.get('i1'))?.crossedOffAt).not.toBeNull();
  });

  it('restores a crossed-off item', async () => {
    await pair(MILK_CODE, 'Milk');
    await db.items.put(item('i1', 'Milk', { crossedOffAt: AT }));
    setup();

    await scan(MILK_CODE);

    await waitFor(() =>
      expect(status()).toHaveTextContent('Restored "Milk" on Weekly.'),
    );
    expect((await db.items.get('i1'))?.crossedOffAt).toBeNull();
  });

  it('handles several scans in a row in order and stays open', async () => {
    await pair(MILK_CODE, 'Milk');
    await pair(BREAD_CODE, 'Bread');
    const { onClose } = setup();

    await scan(MILK_CODE);
    await scan(BREAD_CODE);
    await scan(MILK_CODE);

    await waitFor(() =>
      expect(status()).toHaveTextContent('Crossed off "Milk" on Weekly.'),
    );
    expect(
      (await db.items.toArray()).map((row) => [
        row.name,
        row.crossedOffAt !== null,
      ]),
    ).toEqual([
      ['Milk', true],
      ['Bread', false],
    ]);
    expect(onClose).not.toHaveBeenCalled();
    expect(screen.getByTestId('scanner')).toBeInTheDocument();
  });

  it('treats a removed pairing as unknown and opens the name prompt', async () => {
    await db.barcodes.put({
      barcode: MILK_CODE,
      name: 'Gone',
      version: 1,
      updatedAt: AT,
      deletedAt: AT,
    });
    setup();

    await scan(MILK_CODE);

    expect(await screen.findByRole('dialog')).toBeInTheDocument();
  });
});

describe('ScanSession with no list open', () => {
  it('saves the name to Manage items and confirms it', async () => {
    await pair(MILK_CODE, 'Milk');
    setup(null);

    await scan(MILK_CODE);

    await waitFor(() =>
      expect(status()).toHaveTextContent('Saved "Milk" to Manage items.'),
    );
    expect(await db.preservedNames.toArray()).toMatchObject([
      { name: 'Milk', source: 'scanned', state: 'pending', householdId: 'h1' },
    ]);
    expect(await db.items.count()).toBe(0);
  });

  it('says a known name is already saved and creates no row', async () => {
    await pair(MILK_CODE, 'Milk');
    await db.suggestions.put({
      name: 'Milk',
      nameKey: 'milk',
      useCount: 1,
      lastUsedAt: AT,
    });
    setup(null);

    await scan(MILK_CODE);

    await waitFor(() =>
      expect(status()).toHaveTextContent('"Milk" is already saved.'),
    );
    expect(await db.preservedNames.count()).toBe(0);
  });
});

describe('ScanSession name prompt', () => {
  it('opens a labelled prompt with focus in the input for an unknown barcode', async () => {
    setup();

    await scan(MILK_CODE);

    const dialog = await screen.findByRole('dialog', {
      name: 'Name this product',
    });
    expect(within(dialog).getByLabelText('Item name')).toHaveFocus();
    expect(dialog).toHaveTextContent(MILK_CODE);
  });

  it('saves the pairing and the item, queued pairing first, when a name is confirmed', async () => {
    const user = userEvent.setup();
    setup();
    await scan(MILK_CODE);

    await user.type(await screen.findByLabelText('Item name'), '  Whole milk ');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(status()).toHaveTextContent('Added "Whole Milk" to Weekly.'),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await db.barcodes.get(MILK_CODE)).toMatchObject({
      name: 'Whole Milk',
    });
    expect(
      (await db.outbox.orderBy('seq').toArray()).map((e) => e.mutation.kind),
    ).toEqual(['putBarcode', 'putItem']);
  });

  it('offers suggestions that fill the name', async () => {
    const user = userEvent.setup();
    await db.suggestions.put({
      name: 'Milk',
      nameKey: 'milk',
      useCount: 2,
      lastUsedAt: AT,
    });
    setup();
    await scan(MILK_CODE);

    const input = await screen.findByLabelText('Item name');
    await user.type(input, 'mi');
    await user.click(await screen.findByRole('button', { name: 'Milk' }));

    expect(input).toHaveValue('Milk');
  });

  it.each([
    ['blank', '   '],
    ['over 200 characters', 'x'.repeat(201)],
  ])(
    'rejects a %s name inline, keeps the prompt open and saves nothing',
    async (_label, typed) => {
      const user = userEvent.setup();
      setup();
      await scan(MILK_CODE);

      await user.type(await screen.findByLabelText('Item name'), typed);
      await user.click(screen.getByRole('button', { name: 'Save' }));

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'Enter a name of 1 to 200 characters.',
      );
      expect(screen.getByRole('dialog')).toBeInTheDocument();
      expect(await db.barcodes.count()).toBe(0);
      expect(await db.outbox.count()).toBe(0);
    },
  );

  it('accepts a name of exactly 200 characters', async () => {
    const user = userEvent.setup();
    setup(null);
    await scan(MILK_CODE);

    await user.click(await screen.findByLabelText('Item name'));
    await user.paste('x'.repeat(200));
    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(await db.barcodes.count()).toBe(1);
  });

  it.each([
    [
      'the Cancel button',
      async (user: ReturnType<typeof userEvent.setup>) =>
        user.click(screen.getByRole('button', { name: 'Cancel' })),
    ],
    [
      'Escape',
      async () => {
        act(() => {
          screen
            .getByRole('dialog')
            .dispatchEvent(new Event('cancel', { cancelable: true }));
        });
      },
    ],
  ])(
    'saves nothing and stays open when cancelled with %s, and the code can be scanned again',
    async (_label, cancel) => {
      const user = userEvent.setup();
      const { onClose } = setup();
      await scan(MILK_CODE);
      await screen.findByRole('dialog');

      await cancel(user);

      await waitFor(() =>
        expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
      );
      expect(await db.barcodes.count()).toBe(0);
      expect(await db.outbox.count()).toBe(0);
      expect(await db.items.count()).toBe(0);
      expect(await db.preservedNames.count()).toBe(0);
      expect(onClose).not.toHaveBeenCalled();
      expect(screen.getByTestId('scanner')).toBeInTheDocument();

      await scan(MILK_CODE);
      expect(await screen.findByRole('dialog')).toBeInTheDocument();
    },
  );

  it('ignores a scan that arrives while the prompt is open and says why', async () => {
    const user = userEvent.setup();
    await pair(BREAD_CODE, 'Bread');
    setup();
    await scan(MILK_CODE);
    await user.type(await screen.findByLabelText('Item name'), 'Mil');

    await scan(BREAD_CODE);

    await waitFor(() =>
      expect(status()).toHaveTextContent(
        'Finish naming the current product first',
      ),
    );
    expect(screen.getByLabelText('Item name')).toHaveValue('Mil');
    expect(screen.getByLabelText('Item name')).toHaveFocus();
    expect(await db.items.count()).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    await scan(BREAD_CODE);
    await waitFor(() =>
      expect(status()).toHaveTextContent('Added "Bread" to Weekly.'),
    );
  });

  it('hands focus back to the control that was focused when the prompt closes', async () => {
    const user = userEvent.setup();
    setup();
    const control = screen.getByRole('button', { name: 'Close scanner' });
    control.focus();
    await scan(MILK_CODE);
    await screen.findByRole('dialog');

    await user.click(screen.getByRole('button', { name: 'Cancel' }));

    await waitFor(() =>
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument(),
    );
    expect(control).toHaveFocus();
  });

  it('shows a name with markup as literal text in the status line and the suggestions', async () => {
    const user = userEvent.setup();
    const markup = '<img src=x onerror=alert(1)>';
    await pair(BREAD_CODE, markup);
    await db.suggestions.put({
      name: markup,
      nameKey: nameKey(markup),
      useCount: 1,
      lastUsedAt: AT,
    });
    const { container } = setup();

    await scan(BREAD_CODE);
    await waitFor(() =>
      expect(status()).toHaveTextContent(
        'Added "<img Src=x Onerror=alert(1)>" to Weekly.',
      ),
    );
    await scan(MILK_CODE);
    await user.type(await screen.findByLabelText('Item name'), '<img');

    expect(
      await screen.findByRole('button', { name: markup }),
    ).toBeInTheDocument();
    expect(container.querySelector('img')).toBeNull();
  });

  it('traps Tab and Shift+Tab inside the prompt', async () => {
    const user = userEvent.setup();
    setup();
    await scan(MILK_CODE);
    const input = await screen.findByLabelText('Item name');
    const cancel = screen.getByRole('button', { name: 'Cancel' });

    await user.tab({ shift: true });
    expect(cancel).toHaveFocus();
    await user.tab();
    expect(input).toHaveFocus();
  });

  it('discards the prompt and saves nothing when the session is closed under it', async () => {
    const view = setup();
    await scan(MILK_CODE);
    await screen.findByRole('dialog');

    view.unmount();

    expect(await db.barcodes.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });
});

describe('ScanSession failures', () => {
  it('shows an assertive error for an invalid code and stays open', async () => {
    const { onClose } = setup();

    await scan('12345');

    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent(
      'That is not a valid barcode number. Nothing was saved.',
    );
    expect(status()).not.toHaveTextContent('valid barcode');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(onClose).not.toHaveBeenCalled();
  });

  it('shows an inline error, keeps the prompt and the typed name, and writes nothing when no household is known', async () => {
    const user = userEvent.setup();
    await db.meta.clear();
    setup();
    await scan(MILK_CODE);

    await user.type(await screen.findByLabelText('Item name'), 'Milk');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    const dialog = screen.getByRole('dialog');
    expect(await within(dialog).findByRole('alert')).toHaveTextContent(
      'Your household is not known on this device yet',
    );
    expect(screen.getByLabelText('Item name')).toHaveValue('Milk');
    expect(await db.barcodes.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
    expect(await db.items.count()).toBe(0);
    // The suggestion list may load; nothing may be written to the server.
    expect(
      vi
        .mocked(fetch)
        .mock.calls.filter(
          ([url, init]) =>
            String(url).includes('/barcodes') ||
            (init?.method ?? 'GET') !== 'GET',
        ),
    ).toEqual([]);
  });

  it('keeps the prompt open when the local save throws and saves on a retry', async () => {
    const user = userEvent.setup();
    vi.spyOn(db.items, 'put').mockRejectedValueOnce(new Error('disk full'));
    setup();
    await scan(MILK_CODE);
    await user.type(await screen.findByLabelText('Item name'), 'Milk');
    await user.click(screen.getByRole('button', { name: 'Save' }));

    expect(
      await within(screen.getByRole('dialog')).findByRole('alert'),
    ).toHaveTextContent('Could not save the scan on this device.');
    expect(await db.barcodes.count()).toBe(0);

    await user.click(screen.getByRole('button', { name: 'Save' }));

    await waitFor(() =>
      expect(status()).toHaveTextContent('Added "Milk" to Weekly.'),
    );
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(await db.barcodes.count()).toBe(1);
  });

  it('shows an error and leaves a crossed-off item as it was when restoring it fails', async () => {
    await pair(MILK_CODE, 'Milk');
    await db.items.put(item('i1', 'Milk', { crossedOffAt: AT }));
    vi.spyOn(db.items, 'put').mockRejectedValueOnce(new Error('disk full'));
    setup();

    await scan(MILK_CODE);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save the scan on this device. Please try again.',
    );
    expect((await db.items.get('i1'))?.crossedOffAt).toBe(AT);
    expect(await db.outbox.count()).toBe(0);
  });

  it.each(['../../x', '123/../456'])(
    'treats the path-like code %s as an invalid barcode with no request and no queue entry',
    async (value) => {
      setup();

      await scan(value);

      expect(await screen.findByRole('alert')).toHaveTextContent(
        'That is not a valid barcode number.',
      );
      expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
      expect(await db.outbox.count()).toBe(0);
      expect(fetch).not.toHaveBeenCalled();
    },
  );

  it('shows an error and leaves the list unchanged when the local save throws', async () => {
    await pair(MILK_CODE, 'Milk');
    vi.spyOn(db.items, 'put').mockRejectedValueOnce(new Error('disk full'));
    setup();

    await scan(MILK_CODE);

    expect(await screen.findByRole('alert')).toHaveTextContent(
      'Could not save the scan on this device. Please try again.',
    );
    expect(await db.items.count()).toBe(0);
    expect(await db.outbox.count()).toBe(0);
  });

  it('never shows a raw translation key', async () => {
    setup();

    await scan('12345');
    await screen.findByRole('alert');

    expect(screen.getByTestId('scanner').textContent).not.toMatch(
      /scanner\.\w+/,
    );
  });
});
