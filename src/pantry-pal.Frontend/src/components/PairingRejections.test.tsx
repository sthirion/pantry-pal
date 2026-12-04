import 'fake-indexeddb/auto';
import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it } from 'vitest';
import { clearAllStores, db } from '../services/db';
import { PairingRejections } from './PairingRejections';

const rejection = (barcode: string, name: string, at: string) => ({
  barcode,
  name,
  status: 400,
  recordedAt: at,
});

beforeEach(clearAllStores);

describe('PairingRejections', () => {
  it('renders nothing when no pairing was rejected', () => {
    const { container } = render(<PairingRejections />);

    expect(container).toBeEmptyDOMElement();
  });

  it('shows an assertive alert with the barcode, name and status for each rejection, oldest first', async () => {
    await db.pairingRejections.bulkPut([
      rejection('96385074', 'Bread', '2026-01-02T00:00:00.000Z'),
      rejection('4006381333931', 'Milk', '2026-01-01T00:00:00.000Z'),
    ]);

    render(<PairingRejections />);

    const alerts = await screen.findAllByRole('alert');
    expect(alerts).toHaveLength(2);
    expect(alerts[0]).toHaveTextContent(
      'Could not pair barcode 4006381333931 with "Milk" (error 400).',
    );
    expect(alerts[1]).toHaveTextContent('96385074');
    expect(alerts[1]).toHaveTextContent('"Bread"');
  });

  it('is removed for good by its dismiss button, and the other rejection stays', async () => {
    const user = userEvent.setup();
    await db.pairingRejections.bulkPut([
      rejection('4006381333931', 'Milk', '2026-01-01T00:00:00.000Z'),
      rejection('96385074', 'Bread', '2026-01-02T00:00:00.000Z'),
    ]);
    render(<PairingRejections />);

    await user.click(
      await screen.findByRole('button', {
        name: 'Dismiss the notice about barcode 4006381333931',
      }),
    );

    await waitFor(() => expect(screen.getAllByRole('alert')).toHaveLength(1));
    expect(screen.getByRole('alert')).toHaveTextContent('96385074');
    expect(await db.pairingRejections.get('4006381333931')).toBeUndefined();
  });

  it('is still shown after a reload (a fresh mount) until it is dismissed', async () => {
    await db.pairingRejections.put(
      rejection('4006381333931', 'Milk', '2026-01-01T00:00:00.000Z'),
    );
    const first = render(<PairingRejections />);
    await first.findByRole('alert');
    first.unmount();

    const second = render(<PairingRejections />);

    expect(await second.findByRole('alert')).toHaveTextContent('Milk');
  });

  it('shows a name with markup as literal text, never as HTML', async () => {
    const markup = '<img src=x onerror=alert(1)>';
    await db.pairingRejections.put(
      rejection('4006381333931', markup, '2026-01-01T00:00:00.000Z'),
    );

    const { container } = render(<PairingRejections />);

    expect(await screen.findByRole('alert')).toHaveTextContent(markup);
    expect(container.querySelector('img')).toBeNull();
  });

  it('never shows a raw translation key', async () => {
    await db.pairingRejections.put(
      rejection('4006381333931', 'Milk', '2026-01-01T00:00:00.000Z'),
    );

    const { container } = render(<PairingRejections />);
    await screen.findByRole('alert');

    expect(container.textContent).not.toMatch(/scanner\.\w+/);
    expect(
      screen.getByRole('region', {
        name: 'Scanned products that were not saved',
      }),
    ).toBeInTheDocument();
  });

  it('does not show it again after it was dismissed and the page reloaded', async () => {
    const user = userEvent.setup();
    await db.pairingRejections.put(
      rejection('4006381333931', 'Milk', '2026-01-01T00:00:00.000Z'),
    );
    const first = render(<PairingRejections />);
    await user.click(await within(first.container).findByRole('button'));
    first.unmount();

    const { container } = render(<PairingRejections />);

    await waitFor(() => expect(container).toBeEmptyDOMElement());
  });
});
