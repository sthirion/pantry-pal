import type { ReactElement } from 'react';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import '../i18n';
import { ItemRecovery } from './ItemRecovery';
import { ListRecovery } from './ListRecovery';
import { TransferRecovery } from './TransferRecovery';

const NOT_SAVED = 'Your change was not saved. Please try again.';

type Action = () => Promise<boolean>;

const transfer = (recoveryRequired: boolean) => ({
  seq: 3,
  action: 'move' as const,
  sourceListId: 'a',
  sourceItemId: 'i',
  sourceName: 'Milk',
  destinationListId: 'b',
  destinationName: 'Pantry',
  blocked: { reason: 'rejected' as const, status: 409, recoveryRequired },
});

const transferSection = (action: Action, edited: boolean) => (
  <TransferRecovery
    transfers={[transfer(edited)]}
    onDiscard={action}
    onRetry={action}
    onKeepEdits={action}
    onRevertEffect={action}
  />
);

/** Each recovery section with two buttons. */
const sections: [string, (action: Action) => ReactElement][] = [
  [
    'item conflict',
    (action) => (
      <ItemRecovery
        conflicts={[
          {
            mutationId: 'm',
            itemName: 'Milk',
            conflicts: [
              { field: 'name', attemptedValue: 'A', serverValue: 'B' },
            ],
          },
        ]}
        blocked={[]}
        onKeepServer={action}
        onUseMine={action}
        onDiscard={action}
        onRetry={action}
      />
    ),
  ],
  [
    'blocked item edit',
    (action) => (
      <ItemRecovery
        conflicts={[]}
        blocked={[
          {
            seq: 1,
            itemName: 'Milk',
            reason: 'rejected',
            status: 409,
            changes: { name: 'A' },
            details: [],
          },
        ]}
        onKeepServer={action}
        onUseMine={action}
        onDiscard={action}
        onRetry={action}
      />
    ),
  ],
  [
    'list review',
    (action) => (
      <ListRecovery
        entries={[
          {
            key: 'a:name',
            listId: 'a',
            listName: 'Market',
            field: 'name',
            kind: 'conflict',
            attemptedValue: 'A',
            serverValue: 'B',
            details: [],
          },
        ]}
        onDismiss={action}
        onResubmit={action}
      />
    ),
  ],
  ['rejected transfer', (action) => transferSection(action, false)],
  ['edited transfer', (action) => transferSection(action, true)],
];

describe.each(sections)('a failed %s button', (_name, renderSection) => {
  it.each([0, 1])(
    'keeps the entry and says so for button %i, until it works',
    async (index) => {
      const user = userEvent.setup();
      const action = vi
        .fn<Action>()
        .mockRejectedValueOnce(new Error('secret detail'))
        .mockResolvedValue(true);
      render(renderSection(action));
      const button = screen.getAllByRole('button')[index]!;

      await user.click(button);

      expect(
        screen.getByText(NOT_SAVED, { selector: '[role="alert"]' }),
      ).toBeVisible();
      expect(screen.queryByText(/secret detail/)).not.toBeInTheDocument();
      expect(button).toHaveFocus();
      await user.keyboard('{Enter}');
      expect(screen.queryByText(NOT_SAVED)).not.toBeInTheDocument();
    },
  );
});
