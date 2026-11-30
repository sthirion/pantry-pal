# Story 48 Design: Favourite items (backend + shared contract)

Status: implemented in the backend and shared packages; the frontend (@code-frontend) follows this contract. Updated for the owner-approved ordering decision (favourite intents resolve by timestamp without review; matching changes never conflict).
These are implementation design choices (AC-16), not owner-approved contracts. Only `favorite: boolean` on items and `favorite:false` on tombstones is approved at field level.

## 1. Data model and migration (`0005_favorite_items.sql`)

`list_item` gains two columns (own migration so renumbering at merge with #47 is trivial):

| Column | Type | Meaning |
| --- | --- | --- |
| `favorite` | integer boolean, NOT NULL, default 0 | The household-wide flag. Existing rows become false. |
| `favorite_intent_at` | integer, nullable | Ordering register: device action time (epoch ms) of the winning explicit favourite/unfavourite intent. NULL until an explicit intent is recorded. |

- Representation: a last-writer-wins register per item (`favorite` + `favorite_intent_at`). No separate history table, so there is nothing to prune: retention is one integer per live item. A soft delete (single delete, `deleteBatch`, list delete) sets `favorite=false, favorite_intent_at=NULL`, so a tombstone has no favourite state and no ordering history; a later re-add/restore starts from scratch.
- The register only moves forward: it advances on an applied change and on an explicit no-op unfavourite that is newer than it. A repeated `true` never advances it.

## 2. Ordering rules (`resolveFavorite` in `item-rules.ts`)

Intent = `{ value, at }` where `at` is the device action time in epoch ms (never clamped to the server clock; clock skew is accepted).
1. intent value equals the stored value: no-op. Only an explicit `false` that is newer than the register (or when the register is NULL) records `at` (no version, no journal, no event). A `true` records nothing.
2. intent differs: it wins when the register is NULL, `at` > register, or `at` == register and the intent is `false` (equal timestamps resolve to unfavourite). Otherwise it loses (`lost`).
3. Equal-valued intents give that value in any arrival order. Omitted `favorite` is never an intent. Create-as-favourite counts at creation time (`changedAt`); a create/same-name copy with `false` is not an intent.
Known limit: because a repeated `true` is a no-op that does not advance the register (AC-7), a `true` no-op at time t is not compared later; only applied/recorded intents are.

## 3. Timestamp transport

- Item mutation (`PUT /api/lists/:listId/items/:itemId` with `mutationId`): new top-level field `favoriteChangedAt` (ISO 8601 datetime with offset, same `changedAtSchema` as `changedAt`). **Required when `changes.favorite` is present and rejected (400) when it is not.** The frontend must send the time of the user's tap, captured when the action is queued (not at replay) and persisted in the outbox entry.
- Legacy upsert (`PUT` without mutation keys): `favorite` is optional boolean; its action time is the body `changedAt`.
- Normalization: parsed with `Date.parse` to epoch ms (sub-millisecond precision dropped, offsets honoured). Never clamped.
- The receipt stores the canonical changes including `favoriteChangedAt` (epoch ms); `MUTATION_ID_REUSED` therefore also fires if the same `mutationId` is replayed with another action time.

## 4. Request / response shapes

Mutation request:
`{ "mutationId": "<uuid>", "baseItemRevision": 3, "changes": { "favorite": true }, "favoriteChangedAt": "2026-11-13T10:01:30.000Z" }`
`changes` is strict: `name?`, `crossedOff?`, `favorite?` (booleans only; at least one). Non-boolean (`"true"`, 1, null, object, array), unknown fields, a missing/extra `favoriteChangedAt` -> 400 `validation_failed`, nothing stored.
Mutation response (unchanged envelope `ItemMutationResponse`): `{ mutationId, item, itemRevision, version, appliedFields: ['favorite'?...], conflicts: [...], replayed }`. The `favorite` arm of the conflict union (`{ "field": "favorite", "attemptedValue": true, "serverValue": false }`) stays in the shared type but the server no longer emits it.
Item (create/update/mutation/sync/list): `{ id, listId, name, crossedOffAt, favorite, version, itemRevision, updatedAt, deletedAt }`; `favorite` is always a boolean. A tombstone (`deletedAt != null`) always has `favorite:false`.
Legacy upsert body: `{ name, crossedOff, favorite?, changedAt }`.

## 5. Merge behaviour (mutation)

- `favorite` is its own field; it merges with rename/cross-off from the same base in either order, no conflict. A favourite change leaves `name`/`crossedOffAt` untouched, records no suggestion, and advances `itemRevision`/`version` once with a journal entry `fields:['favorite']` and a sync event.
- Stale request whose `favorite` equals the server value: accepted, `appliedFields` without `favorite`, no conflict, no version change (even if `favorite` changed after the base).
- Differing value: **ordered by time, never reviewed (owner decision)**. The intent is resolved by `resolveFavorite` against the register whether or not the field changed after the base: a later intent (or an unfavourite at an exact tie) applies and advances version, journal and register once; a superseded intent is acknowledged in the existing 200 `accepted` path with `appliedFields` without `favorite`, `conflicts` empty, and the item, register, version and journal unchanged (a receipt is still stored, so a replay returns the same answer). Other fields of the same request are applied independently. Arrival order does not change the outcome.
- Matching values (`name`, `crossedOff`, `favorite`) are no-ops even when the field overlaps a newer change: no conflict, no version. Only a differing `name` or `crossedOff` that overlaps a newer change is reported in `conflicts` (server value kept; the client blocks the entry for review).
- Explicit unfavourite on an already non-favourite item: the register is stored in the same transaction as the receipt (before the response); visible state, version, journal unchanged. If the write fails the transaction rolls back and the request is not acknowledged (500).
- Existing receipts/idempotency, `BASE_VERSION_AHEAD`, 404 for a deleted item (no resurrection), 403 before lookup, 401 are unchanged.

## 6. Missing ordering information (AC-10)

Trigger (documented, existing code, no new status): the mutation's `baseItemRevision` is below the item's `prunedThroughItemRevision`, i.e. the server no longer has the history needed to tell whether the field changed since the client's base. The server then returns **409 `BASE_VERSION_EXPIRED`** (existing code and body, current item included), keeps `favorite`, version and register unchanged, and records nothing. The client treats a 4xx as "blocked for review" (existing outbox behaviour). The second source of unavailable ordering information is a missing action time: the server rejects such a mutation with 400 `validation_failed` (`favoriteChangedAt` required), so the client must never send one; an outbox entry persisted without its action time must be blocked for review on the client instead of being sent or dropped.
A replay of an already-recorded `mutationId` is still answered from its receipt even if the base later expired.

## 7. Legacy upsert (`item-service.ts`)

- Omitted `favorite`: existing item keeps value and register; a new item is false with NULL register. Not an intent.
- Explicit boolean: an intent at `changedAt` (create-as-favourite counts at creation time). Applies on put-existing even when the name/cross-off part is an ignored stale write (the favourite is ordered by its own time).
- Same-name distinct-item copy: only `favorite:true` is an intent (creation time); omitted/false never unfavourites. Worked example (Alex/Sam) is covered by unit tests in both arrival orders; Sam's 10:03 repeated true is a no-op and does not advance the register.
- Undelete/re-add/legacy restore of a tombstone: active, non-favourite, unless the request carries an explicit `favorite:true` (applies at its own time). Journal for a restore never carries a stale stored favourite.
- Deleted-id late favourite via mutation -> 404; via legacy put of a stale write for a tombstone -> unchanged tombstone, no resurrection.

## 8. Clear (batch delete)

No new endpoint: `POST /api/lists/:listId/items/delete-batch` (`itemIds` min 1, **max 500**, existing) is reused. Tombstones it writes report `favorite:false`. The frontend must split the crossed-off ids into chunks of <= 500 (current `clearCrossedOff` slices to the first 500: a defect to fix), send them sequentially, keep confirmed deletions, and leave items of a failed chunk (and unsent chunks) visible/retryable. N=0 sends nothing.

## 9. Frontend / Dexie / outbox expectations (for @code-frontend)

- Item type gets `favorite: boolean` (must be set on locally constructed items, e.g. `mutations.ts` optimistic row, and tombstones `false`). `ItemField`/recovery `Field` must include `'favorite'` (build currently fails in `ItemRecovery.tsx` and `mutations.ts` until then).
- Outbox entry for a favourite toggle stores `changes:{favorite}` plus `favoriteChangedAt` (ISO string captured at tap time), preserved through reload, replay, and `remapPendingIds`; one entry per explicit action (do not coalesce an explicit unfavourite away).
- An unfavourite is always explicit intent when the user tapped it; never derive `false` from a default/untouched field.
- Dexie: add a version that gives existing rows `favorite:false` and resets the sync cursor so rows refill with server values (as the v2 upgrade does).
- Conflict (`conflicts[].field==='name'|'crossedOff'`) and 4xx (404 deleted, 409 BASE_VERSION_EXPIRED/AHEAD) block the entry for review; review must render a `favorite` change (for 4xx on a favourite toggle). The server no longer returns a `favorite` conflict: a superseded favourite intent comes back as a normal confirmation (no `favorite` in `appliedFields`), so the client confirms the entry, drops it from the outbox and shows the returned item state without review.
- Sort: active favourites first, then others, each group in the current order; crossed-off stay in their section.

## 10. Status codes summary

200 accepted (incl. conflicts, no-ops); 400 `validation_failed`; 401 no session; 403 other household (before item lookup); 404 absent/deleted item or list; 409 `MUTATION_ID_REUSED`, `BASE_VERSION_AHEAD`, `BASE_VERSION_EXPIRED`; 409 same-name rename collision (existing).

## 11. Overlap with story #47

Migration `0005_*` and `meta/_journal.json`/snapshot collide (renumber one to 0006 and regenerate its snapshot `prevId`); `schemas.ts`/`types.ts` touch different item types; `db/schema.ts` edits different tables. `api.database.spec.ts` EXPECTED_COLUMNS lists will both change.