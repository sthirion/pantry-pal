# Transaction boundaries

Every multi-step list and item operation, the records it writes, and where it commits.

There is no transaction across the device, the network and the server. A change crosses up to three
boundaries, one after another:

1. The device applies it locally and queues it (IndexedDB).
2. The server applies it (SQLite).
3. The device settles the response, and may then pull (IndexedDB).

See [Recovery between boundaries](#recovery-between-boundaries) for what happens when a later step fails.

## Server (SQLite)

Paths are under `src/pantry-pal/src`. Each row is one `db.transaction`: everything commits or nothing does,
and events and notifications are sent only after the commit. A failed request returns the generic `500` error.

| Operation                                                                             | Records written together                                                                                                           |
| ------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------- |
| List put, change, move (`services/list-service.ts`)                                   | Lists (a move can renumber others), change counter, and the journal entries and receipt where the request has them                 |
| List delete (`services/list-service.ts`)                                              | List and its items, change counter                                                                                                 |
| Item put, change, move (`services/item-service.ts`)                                   | Items, change counter, and the saved names, barcode pairings (on a rename), journal entries and receipt where the request has them |
| Item delete, delete-batch (`services/item-service.ts`)                                | Items, change counter                                                                                                              |
| Item copy or move to another list (`services/item-service.ts`)                        | Source and destination items, change counter, journal entries where a row needs one, receipt                                       |
| Saved-name preserve-batch (`services/suggestion-service.ts`)                          | The saved names of the batch                                                                                                       |
| Saved-name delete (`services/suggestion-service.ts`)                                  | The saved name, after the in-use check in the same transaction                                                                     |
| Saved-name rename (`services/suggestion-service.ts`, `services/name-rename.ts`)       | Saved name, every item holding it, pairings, journal entries, change counter                                                       |
| Sync read (`services/sync-service.ts`)                                                | Nothing; one transaction gives a consistent snapshot                                                                               |
| Barcode put and delete, appearance writes, purge, journal pruning, push subscriptions | The rows of that operation, one transaction each                                                                                   |
| Admin create user and reset password (`admin-commands.ts`)                            | The account rows, one transaction each                                                                                             |

Creating a household and removing a push subscription are single statements and need no explicit boundary.

## Device (IndexedDB)

Paths are under `src/pantry-pal.Frontend/src/services`. The outbox is the queue of changes still to send,
the cursor is the last server version pulled, and the resync marker (`meta.resync`) says local rows must be
replaced from a full snapshot.

### Local changes

| Operation                                                                                                             | Records written in one transaction                                                                            |
| --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Add, rename, cross off, restore, favourite, delete, move, clear crossed off (`mutations.ts`)                          | Items or lists, outbox; list delete also preserved names and reviews; item delete also the item's move review |
| Copy or move to another list (`transfers.ts`)                                                                         | Items, outbox                                                                                                 |
| Scan (`scanOutcome.ts`)                                                                                               | Items, barcodes, preserved names, outbox                                                                      |
| Review resolutions (`itemRecovery.ts`, `listRecovery.ts`, `transferRecovery.ts`, `transfers.ts`, `preservedNames.ts`) | Review entries, outbox and rows, in one transaction or a single write                                         |

A failure writes nothing, and the control that started the change shows an error; a name being typed is kept.
Dismissing a rejected scan pairing (`components/PairingRejections.tsx`) is a single write with no error message:
if it fails, the notice stays.

### Settling an accepted change

| Change                                                                                  | Records written in one transaction                                                                                       |
| --------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------ |
| `putList`, `deleteList`, `putItem`, `deleteItem`, `deleteItems`, `moveList`, `moveItem` | Outbox removal, merged-id remap (rows, list reviews, later queued changes), server row (of a list move: the winning row) |
| `updateItem`, `updateList`                                                              | Outbox removal, rebased later changes, conflict reviews, server row                                                      |
| `transferItem`                                                                          | Outbox removal, move review, server rows; a replayed response instead sets the resync marker                             |
| `putBarcode`                                                                            | Outbox removal and the pairing                                                                                           |

A row with another queued change is not overwritten; a list keeps the fields that are still queued.

Every response is validated as a whole before its transaction starts (`responses.ts`), for settlements, pulls,
preserved names and the saved-name actions alike. An unreadable one starts no transaction.

### Sending preserved names

Names kept for suggestions are not in the outbox. The device sends the `pending` rows of `preservedNames` in
batches (`POST /api/suggestions/preserve-batch`, `sync-engine.ts`), then commits one of these:

| Response  | Records written in one transaction                                                     |
| --------- | -------------------------------------------------------------------------------------- |
| Accepted  | Saved names (`suggestions`) and `preservedNames` (row removed, or marked for a notice) |
| Other 4xx | `preservedNames` moved to `review`                                                     |

A `401` pauses sending, and a network error, `408`, `429` or `5xx` is retried; neither writes anything. If a
transaction fails, the names stay `pending` and are sent again by the next flush, and the sync alert is shown.
The server treats a name it already holds as `existing`.

### Taking a change back

Each row commits together with a new resync marker.

| Trigger                          | Records written with the marker                                                              |
| -------------------------------- | -------------------------------------------------------------------------------------------- |
| Change dropped by the server     | Outbox removal                                                                               |
| Clear batch dropped              | Removal of it and its sibling batches, their items shown again                               |
| List edit answered `404`         | Outbox removal                                                                               |
| List edit blocked, no server row | Outbox removal, list reviews                                                                 |
| Item edit blocked, no server row | Outbox entry marked blocked                                                                  |
| Transfer blocked                 | Outbox entry marked blocked; a moved source restored, and the destination if unchanged since |
| Item created on a missing list   | Preserved name, local item removal, removal of its queued creates                            |
| Replayed transfer                | The settlement itself                                                                        |

A blocked item edit that returns a server row stores the row and marks the entry blocked in one transaction; a
blocked list edit that returns one removes the entry and stores the list reviews and the row. Neither sets a marker.
A create refused with `403` is only marked blocked, a single write. A rejected pairing reverts the barcode row (or
passes the earlier values to a later queued pairing), records the rejection and removes the entry in one transaction.

### Pulls and other writes

| Operation                                                               | Records written in one transaction                                    |
| ----------------------------------------------------------------------- | --------------------------------------------------------------------- |
| Applying a sync response                                                | Lists, items, barcodes, list reviews, cursor, resync marker removal   |
| Switching user, first of two (`clearUserStores`)                        | User stores cleared (outbox, cursor, marker), unsent creates held     |
| Resuming a session, second on a switch (`resume`)                       | User and household ids, held creates re-queued in the outbox          |
| Saved-name cache swap after a rename (`nameRename.ts`)                  | Old name removed from suggestions and preserved names, new name added |
| Saved-name cache refresh (`suggestions.ts`)                             | Suggestions replaced                                                  |
| Saved-name delete, after the server `DELETE` (`nameDeletion.ts`)        | Name removed from suggestions and preserved names                     |
| Sign-out, after the server sign-out (`clearUserStores`, `localData.ts`) | User stores cleared (outbox, cursor, marker), unsent creates held     |

A user switch uses two transactions so that the previous user's data is gone before anything is stored for the
next one. If the second fails, that data stays cleared, no user or household id is stored, and held creates stay
in `preservedNames`. The sync alert is shown; a later sync can pull a full snapshot (the cursor is gone) and
clear the alert. The ids and held creates are written when `resume` next runs (app reload or sign-in).

## Recovery between boundaries

| Failing step                                         | What happens next                                                                                                                                             |
| ---------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Request, or its response is lost                     | The entry stays queued and is sent again with the same identity. The server may already have committed it; it is not assumed rolled back.                     |
| Server transaction                                   | Nothing changed on the server; the entry stays queued and is retried.                                                                                         |
| Unreadable `2xx` response                            | Nothing is written. The entry, names or cursor stay as they were, the sync alert says so, and the request is retried.                                         |
| Settlement or undo on the device                     | Nothing is written. The entry stays queued, the sync alert offers a retry, and the change is sent again.                                                      |
| Pull after an undo (offline, `5xx` or a local write) | The marker stays, also across a restart, so every later pull requests a full snapshot. A pull removes only the marker that existed when its request was sent. |
| Applying a pull                                      | Rows and cursor are unchanged and the alert stays until a later pull is applied.                                                                              |
| Cache swap after a committed rename                  | The old names stay, the rename is reported as done, and the alert stays until the saved names are refreshed. An old preserved name can remain on that device. |
| Local removal after a committed name delete          | The delete is reported as failed and the cached name stays. Deleting again gets `404`, which counts as deleted, and removes it.                               |
| Clearing the user stores after sign-out              | The stores stay as they were and sign-out reports an error, although the server session has ended.                                                            |

The sync alert tracks sending, pull application and the saved-name refresh separately, so one of them
succeeding does not hide another that still fails.
