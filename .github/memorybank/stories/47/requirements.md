# Requirements Analysis for Story 47: Favourite lists (pinned to the top) and list colours

Source: GitHub issue #47 (`context.md`, story changed 2026-11-29T17:33:27Z), including "Refined requirements" and "Owner clarification: ordering and same-field conflicts". Scope: full stack. Parent #41. Related: #48 (favourite items, out of scope), #49 (rearrange lists and items, not implemented here), #44 (list actions menu, **already merged on main**).

Code read (read-only, worktree at `ef20bd4`): `ListTitleBar.tsx` (menu with Rename and Delete, rename form, delete confirmation, overflow-name replay button), `ListsPage.tsx` (add-list icon button and `CreateListForm`), `ListRow.tsx`, `listsView.ts` (`compareListNames`, `validateListName`), `AppShell.tsx` (account menu), `itemRecovery.ts` and the `en.ts` `*.recovery` strings (the existing "Changes to review" experience), `pantry-pal.Shared` types (`ItemMutationResponse`, rejection codes).

## How to read this document

| Label | Meaning |
| --- | --- |
| **[owner]** | Owner-approved outcome stated in the issue (refined requirements, owner clarification or original AC). |
| **[D#]** | Design decision D1-D11 from `plan.md`. **These are proposals taken as fixed for implementation; they are NOT owner decisions** and are listed for human review in the PR. Where an AC depends on one, the AC cites it. |
| **[added]** | Detail added here to make an outcome testable; reviewable together with the D# items. |
| `@unit` | Dev phase (`--dev`): written by the implementers with the code. |
| `@integration`, `@e2e` | QE phase (`--qe`): written by the QE agents after implementation. Never part of the dev phase. |

Owner-approved outcomes (summary):

1. Favourite add/remove from the list-page menu; favourites first with a star; each group keeps case-insensitive name order **until #49 lands**, then #49's user-defined order inside each group. [owner]
2. Colour from a small fixed palette or none, from the list menu; tints the Lists row and the current list-page title area; "no colour" restores the default. [owner]
3. Palette meets WCAG AA text contrast in both themes; colour is never the only cue; keyboard and screen-reader accessible; readability, focus and touch targets verified in both themes. [owner]
4. Concurrent changes to different fields of one list all survive (rename+favourite, rename+colour, favourite+colour); separately queued changes stay independent when a rename is rejected; names and items never lost. Whole-list last-write-wins is insufficient. [owner]
5. Same-field conflict: **keep the current server value; keep the attempted value in "Changes to review" for the member to resolve; it must survive reload.** Both delivery orders tested. [owner]
6. Create/update and sync responses expose `favorite` and `color`; invalid colour is `400 validation_failed` with path `color`; household authorization from the session. Existing and cached rows default to not favourite, no colour. [owner]

## Linked work items

| Relation | Item | Effect |
| --- | --- | --- |
| Parent | #41 | Light/dark already follows the device scheme; no theme switch work. |
| Related | #44 (closed, merged) | The list-page menu exists on main. #47 **extends** it; Rename, Delete, the delete confirmation, the overflow-name button, the add-list button on Lists and the account menu in `AppShell` keep their current behaviour (AC-14). |
| Related | #49 | Introduces user-defined order. Not implemented here: no `position` field. #47 keeps a **single seam** for the in-group order (AC-4). |
| Related | #48 | Item favourites: out of scope. The list change-set pattern mirrors the item one (story #37). |
| Related | #42, #43, #46, #52 | Layout stories, not prerequisites. Regression checks after each lands (see Discovered requirements). |

## Level 1: Requirements

- REQ-LISTS-001: The system shall store a household-wide `favorite` flag per list and let a member change it from the list-page menu. Actor: household member (owner or member role). Must. Story #47.
- REQ-LISTS-002: The Lists screen shall show favourite lists first, each with a star, then the other lists; inside each group the current case-insensitive name order. Must.
- REQ-LISTS-003: The system shall store a household-wide `color` (a key of a fixed six-colour palette, or none) per list, changeable from the list-page menu; the colour tints the Lists row and the list-page title area. Must.
- REQ-LISTS-004: Palette colours shall meet WCAG 2.1 AA text contrast in both themes; favourite status shall have a non-colour cue; all new controls shall be keyboard and screen-reader operable. Must.
- REQ-LISTS-005: Changes to different fields (`name`, `favorite`, `color`) of one list shall merge field by field, online or offline, in either delivery order, without losing names or items. Must.
- REQ-LISTS-006: A same-field overlap shall keep the server value and persist the attempted value in "Changes to review" across reload, with keep-server and resubmit actions. Must.
- REQ-LISTS-007: A rejected rename shall not discard an independently queued favourite or colour change. Must.
- REQ-LISTS-008: List create/update and sync responses shall expose `favorite` and `color`; invalid input shall return `400 validation_failed` naming the failing path; the household shall come from the session. Must.
- REQ-LISTS-009: Existing lists, server and cached, shall read as not favourite with no colour; older cached clients using the legacy `PUT {name, changedAt}` shall keep working. Must.
- REQ-LISTS-010: Favourite and colour changes shall work offline: saved locally at once, queued, synced later, idempotent on replay. Must.
## Level 2: Refined acceptance criteria

### Favourite and ordering

- **AC-1 Add favourite** [owner]: Given a list that is not a favourite, when a member chooses "Add to favourites" in its menu, then the list moves to the first group with a star at once on that device and, after sync, on every other household device; the menu item then reads "Remove from favourites".
  - Negative: Given the mutation is rejected non-retryably (for example `403`), then the star returns to the server value, the change appears in "Changes to review" as a blocked entry, and other queued changes of the list are not affected (see AC-27).
- **AC-2 Remove favourite** [owner]: Given a favourite list, when a member chooses "Remove from favourites", then the star disappears and the list returns to the second group in name order, for everyone.
- **AC-3 Grouping and order** [owner + D10]: Favourites come first, then non-favourites; inside each group `compareListNames` (case-insensitive: "aldi" sorts with "Aldi"). Given all lists are favourites, or none is, then one group appears in name order with no empty group and no heading. Deleted lists are never shown, favourite or not. The `ul` stays a single list.
- **AC-4 Ordering seam for #49** [owner + D10]: The in-group order is produced in one place (`listsView`) so #49 can replace it with its user-defined order without touching grouping, rows or sync. #49 is not implemented here: no `position` field, no reorder UI. After #49 lands, favourites still come first and #49's order applies inside each group (verified in #49, not here).

### Colour

- **AC-5 Choose a colour** [owner + D11]: Given a list, when a member picks one of six palette colours (`red`, `orange`, `green`, `teal`, `blue`, `purple`) in the menu, then the row on Lists and the title area on the list page (`.items-title-bar`, current layout) show a tint of that colour at once and on other devices after sync. The tint covers the row and the title area, not only the text.
- **AC-6 No colour** [owner]: Given a coloured list, when a member picks "No colour", then both screens return to the default look and `color` is `null` on the wire.
- **AC-7 Picker presentation** [D11, added]: The menu has a "Colour" group offering the six colours and "No colour". The current choice carries a check mark and its translated colour name (not colour alone). Each colour has a translated text name in `en.ts`. An unknown key read from storage or the server renders the default look and "No colour" checked, without an error.
- **AC-8 List-page state** [added]: Given a favourite list, its page shows a star by the title (glyph hidden from assistive tech) and the favourite state is available as text outside the `h1`, so the heading's accessible name stays the list name.

### Accessibility

- **AC-9 Contrast** [owner text contrast; exact tint and palette values D11 proposal]: In light and dark themes, for each of the six colours, text on the tinted row and title area (list name, remaining count pill, favourite text) has contrast of at least 4.5:1. Control boundaries, the star and the check mark have at least 3:1 against their surface; the focus indicator has at least 3:1 against the tinted and the untinted surface. Each tint is distinguishable from the uncoloured surface with a luminance ratio of at least exactly 1.2:1 against `--color-surface` for rows and `--color-bg` for the title area, and every colour differs from every other. The exact proposed light/dark tint palette values remain D11 proposals pending human review, not owner-approved: light mode red `#F8DADA`, orange `#F8E7CC`, green `#DAEBDD`, teal `#D4EBE8`, blue `#DCE6F8`, purple `#E6DDF4`; dark mode red `#4A2929`, orange `#4A3927`, green `#29402F`, teal `#29403E`, blue `#29384A`, purple `#3C2F4A`. Token pairs are asserted in `theme.test.ts`; computed colours are verified in a browser, not jsdom.
- **AC-10 Non-colour cues and screen reader** [owner + added]: Favourite status is a star plus text; the colour is never the only way to tell favourite or the selected colour. On a Lists row the favourite link name includes "Favourite" (visually hidden text; star glyph `aria-hidden`). Choosing a menu action announces its result through a polite status ("Added to favourites", "Colour set to Teal", "Colour removed"); the colour name is announced in the picker, not on the row (see Open questions).
- **AC-11 Keyboard** [owner + added]: The favourite item and every colour option are reachable and operable by keyboard: Arrow Up/Down, Home and End move through all menu items including colours (the current handler only finds `role="menuitem"`, so colour options must be covered); Enter or Space activates; Escape closes and returns focus to the menu button; after a choice the menu closes and focus returns to the menu button. Visible focus ring.
- **AC-12 Targets** [owner]: Each new menu control is at least 44 px tall and wide enough for its label, in both themes, at a 360 px viewport.
- **AC-13 Forced colours** [D11]: With forced colours active, rows and the title area use system colours (`Canvas`, `CanvasText`, `Highlight` focus outline), the star and the check mark remain visible and text stays readable; tint fills may be suppressed but a 1 px border keeps rows distinguishable.
- **AC-14 Existing controls preserved** [owner: current layout, #44 merged]: Rename and Delete remain the first menu items with unchanged behaviour (rename form, duplicate-name message, delete confirmation, focus return); the add-list button and `CreateListForm` on Lists, the account menu, the overflow-name replay button and its dialog, and `shell.alerts` are unchanged. The create form gains no colour or favourite input; a new list is not favourite, no colour.

### Defaults and compatibility

- **AC-15 Existing server rows** [owner]: Given lists that existed before the migration, then sync and the lists API return `favorite: false`, `color: null`, a `listRevision` of `1`, and rename, delete and items keep working. The migration does not bump `version`.
- **AC-16 Cached local rows** [owner + D9]: Given Dexie rows saved before this change (no `favorite`, `color`, `listRevision`), then the app reads them as `false`, `null`, `1` with no crash, before and after the next pull. The Dexie upgrade clears the sync cursor so the next pull refreshes the fields.

### API

- **AC-17 Response fields** [owner + D3]: Create, update, mutation and delete responses and `GET /api/sync` list objects include `favorite` (boolean, never null), `color` (palette key or `null`) and `listRevision` (merge base, not a sync cursor).
- **AC-18 Validation** [owner + D1/D3]: `color` that is not a lower-case palette key or `null` (unknown string, wrong case such as `"Red"`, empty string, number, object) returns `400 validation_failed` with detail path `color` and changes nothing. `favorite` that is not a boolean (`"true"`, `1`) returns `400` path `favorite`. A mutation body with `changes: {}` or with an unknown key returns `400` path `changes`; a bad `mutationId` or `baseListRevision` returns `400` with that path. Several invalid fields are all reported. The same `color` and `favorite` validation applies on the legacy body.
- **AC-19 Authorization** [owner]: The household comes from the session, never from the body. A list of another household returns `403` and is unchanged (mutation and legacy); no session returns `401`. Owner and member roles may change both fields. Idempotency receipts are scoped to the household.
- **AC-20 Legacy compatibility** [D4]: `PUT {name, changedAt}` still creates, and renames an existing list under the existing last-write-wins rules, leaving `favorite` and `color` unchanged. For a deleted or unknown list id, legacy `PUT` remains the legacy create/rename upsert: an existing deleted list may be restored and a live list may be renamed or an unknown id may be created only by this legacy shape and the existing `changedAt` rules. It is never evaluated as a changed-field mutation and never uses the mutation revision, conflict, replay or journal merge path. Optional `favorite`/`color` on a legacy body set initial values on create and apply on an existing list only when the request is not stale. A legacy rename that changes the name advances `listRevision` and journals `name`, so a mutation based on an older revision sees the overlap.
- **AC-21 Omitted versus null** [D3]: In `changes`, an omitted field is unchanged; `color: null` clears the colour; `favorite: false` clears the flag.
- **AC-22 Timestamps** [D5]: A favourite or colour change advances `version` and `listRevision` but not `updatedAt`; it therefore cannot make an older legacy rename or a delete look stale. The delete rule is unchanged.
### Merge, conflicts, offline

- **AC-23 Different fields merge, online** [owner + D2]: For each pair rename+favourite, rename+colour, favourite+colour, changed concurrently from the same base revision on two devices, both changes survive in **both delivery orders**; the name and all items are intact; the second response lists the applied fields and no conflict.
- **AC-24 Different fields merge, offline** [owner + D2/D8]: The same three pairs, with one or both devices offline and the outboxes flushed in either order, converge on both values on both devices.
- **AC-25 Same-field conflict** [owner + D2]: Given two changes to the same field of one list from the same base revision (for example colour red and colour blue), then whichever is delivered second is not applied: the server value is kept and the response returns the conflict (`field`, `serverValue`, `attemptedValue`). Both delivery orders are tested. Other fields of the same mutation, if any, apply. Equal values do not conflict [added].
- **AC-26 Review entry** [owner + D8]: A conflict is stored in Dexie (`listConflicts`) and shown under "Changes to review" on the Lists screen and on the affected list's page, with the list name, the field, "Current value" and "Your value", and two actions: "Keep current" (drops the entry, keeps the server value) and "Use my value" (resubmits as a new mutation from the current base revision with a new `mutationId`). The entry survives a reload and is removed only by those actions. At most one entry per list and field; a newer attempted value replaces an older one [added]. If a resubmission conflicts again, a new entry appears. The visible row shows the server value while an entry is pending.
- **AC-27 Rejected rename is independent** [owner + D7]: A mutation is atomic. The client sends one mutation per changed field, so when a rename is rejected (`409 name_taken`) or dropped, a separately queued favourite or colour change is still sent and applied, stays visible after reload, and the name returns to the server value. The rejected rename appears in "Changes to review" as a blocked entry with a discard action. A blocked edit only holds later queued edits of the same list and field.
- **AC-28 Delete race** [D6]: A changed-field mutation for a deleted or unknown list returns `404`; delete wins. The client drops the queued mutation, creates no review entry, and does not revive or recreate the tombstone. This applies even if the deleted id is later addressed by favorite/color-only changed-field mutation; only the legacy `PUT {name, changedAt, ...optional fields}` upsert may follow today's create/rename rules (AC-20).
- **AC-29 Idempotent replay** [D1]: Replaying a `mutationId` with an identical body returns `200` with the original result (`replayed: true`) and no new revision or `version`. Reusing a `mutationId` with a different body or list returns `409 MUTATION_ID_REUSED` and applies nothing.
- **AC-30 Base revision** [D1]: A `baseListRevision` greater than the list's current `listRevision` returns `409 BASE_VERSION_AHEAD`; one older than the pruned journal returns `409 BASE_VERSION_EXPIRED`; nothing is applied and the response carries the current list. The client persists one blocked review entry per list and field in `listConflicts`, survives reload, and shows the list name, field, current server value and attempted value where applicable, a reason-specific explanation, a "Retry" action and a "Discard" action. "Retry" sends the attempted field from the current base revision with a new `mutationId`; if it succeeds or conflicts again, the entry settles or is replaced. "Discard" removes only that entry and sends nothing. The entry stays visible after reload until Retry succeeds or the user Discards it.
- **AC-31 Offline queue** [owner + D8]: Offline favourite/colour changes update the Lists screen from the local store at once, are queued in the outbox in order, and are sent when the connection returns. A network failure or `5xx` keeps the mutation queued and retried with the existing backoff; after recovery it is delivered exactly once. A local-only list folds favourite/colour into its queued create. A pull never overwrites a row with queued changes; once the outbox is empty the row equals the server row.

## API contract summary (D1, D3: proposals)

`PUT /api/lists/:listId` (session required)

| Body | Behaviour |
| --- | --- |
| `{ mutationId, baseListRevision, changes: { name?, favorite?, color? } }` | Changed-field mutation. At least one change; strict object. `200 { mutationId, list, listRevision, version, appliedFields, conflicts, replayed }`. |
| `{ name, changedAt, favorite?, color? }` (any other shape) | Legacy upsert (AC-20). `201` created, `200` otherwise. |

Statuses: `400 validation_failed` (`details[].path`), `401`, `403`, `404` (changed-field mutation on a deleted or unknown list), `409` (`name_taken`, `BASE_VERSION_AHEAD`, `BASE_VERSION_EXPIRED`, `MUTATION_ID_REUSED`), `5xx` unchanged. Migration `0006` adds `favorite` (default 0), `color` (null), `list_revision` (default 1), `pruned_through_list_revision` (default 0) and tables `list_change`, `list_mutation_receipt`. This value is coordinated with #48, which owns `0005`; renumber only if merge order requires it.

### Concrete JSON examples

Successful changed-field mutation:

```json
{
  "mutationId": "0193d6dc-5f2f-7000-8000-000000000001",
  "list": {
    "id": "0193d6dc-0000-7000-8000-000000000010",
    "name": "Costco",
    "favorite": true,
    "color": "teal",
    "listRevision": 6,
    "version": 42
  },
  "listRevision": 6,
  "version": 42,
  "appliedFields": ["favorite", "color"],
  "conflicts": [],
  "replayed": false
}
```

Same-field conflict with another field applied:

```json
{
  "mutationId": "0193d6dc-5f2f-7000-8000-000000000002",
  "list": {
    "id": "0193d6dc-0000-7000-8000-000000000010",
    "name": "Costco",
    "favorite": true,
    "color": "red",
    "listRevision": 7,
    "version": 43
  },
  "listRevision": 7,
  "version": 43,
  "appliedFields": ["favorite"],
  "conflicts": [
    {
      "field": "color",
      "serverValue": "red",
      "attemptedValue": "blue"
    }
  ],
  "replayed": false
}
```

Validation response with every invalid field's path:

```json
{
  "error": {
    "code": "validation_failed",
    "message": "The request is invalid.",
    "details": [
      { "path": "changes.color", "message": "Must be a lower-case palette key or null." },
      { "path": "changes.favorite", "message": "Must be a boolean." },
      { "path": "baseListRevision", "message": "Must be a positive integer." }
    ]
  }
}
```

Replay of an identical mutation:

```json
{
  "mutationId": "0193d6dc-5f2f-7000-8000-000000000001",
  "list": {
    "id": "0193d6dc-0000-7000-8000-000000000010",
    "name": "Costco",
    "favorite": true,
    "color": "teal",
    "listRevision": 6,
    "version": 42
  },
  "listRevision": 6,
  "version": 42,
  "appliedFields": ["favorite", "color"],
  "conflicts": [],
  "replayed": true
}
```

Rejection examples:

```json
{ "error": { "code": "unauthenticated", "message": "Authentication is required." } }
```

```json
{ "error": { "code": "forbidden", "message": "The list is outside the household." } }
```

```json
{ "error": { "code": "not_found", "message": "The list was deleted or does not exist." } }
```

```json
{ "error": { "code": "BASE_VERSION_EXPIRED", "message": "The base list revision is older than the retained journal." } }
```

```json
{ "error": { "code": "MUTATION_ID_REUSED", "message": "This mutation id was already used with a different body or list." } }
```

The `401`, `403`, `404` and `409` HTTP statuses carry these JSON error bodies; no internal state or stack trace is exposed.

## UI decision matrix

| State | Lists row | List page | Menu |
| --- | --- | --- | --- |
| not favourite, no colour (also cached rows without fields) | default look, no star | default title area | "Add to favourites"; "No colour" checked |
| favourite, no colour | first group, star + hidden "Favourite" | star by title; state text outside `h1` | "Remove from favourites" |
| not favourite, `teal` | teal tint, second group | teal-tinted title area | Teal checked with check mark |
| favourite + colour | first group, star + tint | star + tint | both reflected |
| unknown colour key | default look | default look | "No colour" checked |
| conflict or blocked entry pending | server value shown | server value; entry in "Changes to review" for that list | unchanged |
| loading / load error / empty | unchanged | unchanged | n/a |

## Level 3: BDD acceptance test scenarios

Tags: `@unit` dev phase; `@integration`, `@e2e` QE phase. A and B are two devices of one household unless stated.

```gherkin
Feature: Favourite lists

  Background:
    Given a household with lists "Costco", "aldi" and "Pharmacy", none a favourite

  @unit @e2e
  Scenario: Add a favourite from the list menu
    Given I am on the "Pharmacy" list page
    When I open the list menu and choose "Add to favourites"
    Then the Lists screen shows "Pharmacy" with a star first, then "aldi", then "Costco"
    And the menu item now reads "Remove from favourites"
    And device B shows the same order after it syncs

  @unit @e2e
  Scenario: Remove a favourite
    Given "Pharmacy" is a favourite
    When I choose "Remove from favourites"
    Then "Pharmacy" has no star and is listed after "Costco"

  @unit
  Scenario: Each group keeps case-insensitive name order
    Given "Pharmacy" and "aldi" are favourites
    Then the order is "aldi", "Pharmacy", "Costco"

  @unit @e2e
  Scenario Outline: One group when all or none are favourites
    Given <state>
    Then all lists appear once in name order
    And there is no empty group and no group heading
    Examples:
      | state                          |
      | every live list is a favourite |
      | no live list is a favourite    |

  @unit
  Scenario: A deleted favourite is not shown
    Given "Pharmacy" is a favourite and is deleted on the server
    Then "Pharmacy" is not on the Lists screen

  @unit
  Scenario: In-group order has a single seam for #49
    Given the in-group comparator is replaced by another ordering
    Then favourites still come first and the new order applies inside each group
    And no other module changes

  @unit @e2e
  Scenario: A rejected favourite change reverts and is reported
    Given the server rejects my favourite change with 403
    Then the star returns to the server value
    And "Changes to review" shows a blocked entry with a discard action

  @unit @integration
  Scenario: Existing lists default to not favourite, no colour
    Given a database and a local store created before this change
    When the app loads and syncs
    Then every list has favorite false, color null, listRevision 1 and no star or tint
    And renaming, deleting and items still work
```
```gherkin
Feature: List colours

  @unit @e2e
  Scenario Outline: Pick a colour
    Given the "Costco" list page is open
    When I choose the colour "<colour>" in the list menu
    Then the "Costco" row and its title area show a "<colour>" tint
    And "<colour>" shows a check mark and its name in the picker
    Examples:
      | colour |
      | Red    |
      | Orange |
      | Green  |
      | Teal   |
      | Blue   |
      | Purple |

  @unit @e2e
  Scenario: No colour restores the default look
    Given "Costco" is teal
    When I choose "No colour"
    Then the row and the title area use the default look
    And the stored colour is null

  @unit
  Scenario: Unknown or missing colour renders as default
    Given a cached row without a colour field, or with the unknown key "mauve"
    Then the row shows the default look and "No colour" is checked

  @unit @integration
  Scenario Outline: Invalid colour is rejected
    When I send a list update with color <value>
    Then the response is 400 validation_failed with a detail whose path is "color"
    And the list is unchanged
    Examples:
      | value   |
      | "mauve" |
      | "Red"   |
      | ""      |
      | 3       |
      | {"a":1} |

  @unit @integration
  Scenario Outline: Invalid favourite and invalid change sets are rejected
    When I send a list mutation with <change>
    Then the response is 400 validation_failed with a detail whose path is <path>
    Examples:
      | change                     | path                       |
      | favorite "true"            | "favorite"                 |
      | favorite 1                 | "favorite"                 |
      | changes {}                 | "changes"                  |
      | changes {"position": 2}    | "changes"                  |
      | color "x" and favorite "y" | both "color" and "favorite" |

  @unit @integration
  Scenario: Omitted fields are unchanged and null clears the colour
    Given "Costco" is teal and a favourite
    When I send a mutation with changes {"favorite": false}
    Then the colour is still teal
    When I send a mutation with changes {"color": null}
    Then the colour is null and favorite is false
```

```gherkin
Feature: Field-level merge of concurrent list changes

  Background:
    Given devices A and B hold "Costco" at the same list revision, with items "Milk" and "Eggs"

  @unit @integration @e2e
  Scenario Outline: Different fields both survive, online, in either delivery order
    When device A changes <fieldA> and device B changes <fieldB> from that revision
    And the server receives <first> first and the other second
    Then the list has both new values
    And the second response lists no conflict
    And both devices converge on both values after sync
    And the items "Milk" and "Eggs" are intact and the name is the expected one
    Examples:
      | fieldA          | fieldB        | first |
      | name "Bulk"     | favorite true | A     |
      | name "Bulk"     | favorite true | B     |
      | name "Bulk"     | color "teal"  | A     |
      | name "Bulk"     | color "teal"  | B     |
      | favorite true   | color "teal"  | A     |
      | favorite true   | color "teal"  | B     |

  @unit @integration @e2e
  Scenario Outline: Different fields both survive when a device is offline
    Given <offline> is offline when it makes its change
    When both changes are made and the outboxes flush in the order <order>
    Then both devices end with both values
    Examples:
      | offline | order |
      | A       | A, B  |
      | A       | B, A  |
      | B       | A, B  |
      | B       | B, A  |
      | A and B | A, B  |
      | A and B | B, A  |
    # Unit and integration run every field pair of the previous outline against every row.
    # E2E runs each pair at least once and covers both orders across the pairs.

  @unit @integration @e2e
  Scenario Outline: Same-field overlap keeps the server value, in either delivery order
    When device A sets <field> to <a> and device B sets <field> to <b> from the same revision
    And the server receives <first> first
    Then the server value is <winner>
    And the second response reports a conflict with serverValue <winner> and attemptedValue <loser>
    And the second device's attempted value is kept in "Changes to review"
    Examples:
      | field    | a      | b      | first | winner | loser  |
      | color    | "red"  | "blue" | A     | "red"  | "blue" |
      | color    | "red"  | "blue" | B     | "blue" | "red"  |
      | favorite | true   | false  | A     | true   | false  |
      | favorite | true   | false  | B     | false  | true   |
      | name     | "Bulk" | "Wk"   | A     | "Bulk" | "Wk"   |
      | name     | "Bulk" | "Wk"   | B     | "Wk"   | "Bulk" |

  @unit
  Scenario: The same value on the same field is not a conflict
    When both devices set "Costco" to favourite from the same revision
    Then the second change is applied as a no-op and no review entry is created

  @unit @integration
  Scenario: A same-field conflict does not block the other fields
    Given device B queued color "blue" and favorite true, and the colour conflicts
    Then favorite true is applied and only the colour appears in "Changes to review"

  @unit @e2e
  Scenario: The review entry survives a reload and offers both actions
    Given a colour conflict was parked for "Costco" (server red, mine blue)
    When I reload the app
    Then "Changes to review" on Lists and on the "Costco" page shows "Costco", Colour, "Current value: Red", "Your value: Blue"
    And the "Costco" row still shows red
    When I choose "Keep current"
    Then the entry is gone, the colour stays red and nothing is sent

  @unit @e2e
  Scenario: Use my value resubmits from the current revision
    Given a colour conflict was parked for "Costco" (server red, mine blue)
    When I choose "Use my value"
    Then a new mutation with a new mutationId and the current base revision is sent
    And the colour becomes blue and the entry is gone
    And if the colour changed again meanwhile, a new entry appears instead

  @unit
  Scenario: Only one review entry per list and field
    Given two queued colour changes of device B both conflict
    Then one entry remains, holding the newest attempted value

  @unit @integration @e2e
  Scenario: A rejected rename does not discard an independent favourite or colour change
    Given "Aldi" already exists and device B is offline
    When device B renames "Costco" to "Aldi", marks it favourite and picks teal
    And device B reconnects
    Then the rename is rejected with 409 name_taken
    And "Costco" is a favourite and teal on both devices, also after reload
    And the name stays "Costco" and "Changes to review" shows the rename with a discard action
    And a later queued rename of "Costco" is held while a later colour change is still sent

  @unit @integration
  Scenario: A mutation is atomic
    When one mutation changes name "Aldi" (taken) and favorite true
    Then the response is 409 name_taken and favorite is unchanged

  @unit @integration
  Scenario: A deleted id is not resurrected by changed-field mutation
    Given a list id is deleted and has a tombstone
    When a client sends a changed-field mutation for favorite true or color "teal" to that id
    Then the response is 404
    And the tombstone remains deleted, no list change or mutation receipt is created, and no review entry is created

  @unit @integration
  Scenario: Legacy PUT retains only legacy create and rename behaviour for a deleted id
    Given a list id is deleted and has a tombstone
    When a legacy PUT with name and changedAt is sent for that id
    Then it follows the existing legacy upsert create/rename rules for the tombstone
    And it does not use changed-field mutation conflict, replay or journal merge behaviour

  @unit @integration @e2e
  Scenario: Delete wins over a queued field edit
    Given device A deletes "Costco" and device B, offline, marks it favourite
    When device B reconnects
    Then the mutation returns 404 and is dropped from the outbox
    And "Costco" is not shown on either device, no review entry exists, and the list is not restored

  @unit @integration
  Scenario: Legacy rename from an older cached client
    Given "Costco" is teal and a favourite
    When an older client sends PUT {"name": "Bulk", "changedAt": ...}
    Then the name is "Bulk", the colour is teal and favorite is true
    And the response carries favorite, color and listRevision
    And a mutation based on the earlier revision that changes name now conflicts on name only

  @unit @integration
  Scenario: Legacy create has default fields
    When a client creates a list with PUT {"name": "New", "changedAt": ...}
    Then the response is 201 with favorite false, color null and listRevision 1

  @unit @integration
  Scenario: A favourite or colour change does not move updatedAt
    Given "Costco" was renamed at T
    When a colour change is applied one minute later
    Then updatedAt is still T while version and listRevision have advanced
    And a legacy rename stamped between T and that minute is not rejected as stale because of the colour change

  @unit @integration
  Scenario: Idempotent replay
    When the same mutation (same mutationId and body) is sent twice
    Then both responses are 200, the second has replayed true, and listRevision advanced once

  @unit @integration
  Scenario: A mutation id reused with a different body
    When mutationId M is sent for color "red" and then again for favorite true
    Then the second response is 409 MUTATION_ID_REUSED and nothing changed

  @unit @integration
  Scenario Outline: Base revision rejections
    Given the list is at revision 5 and its journal is pruned through revision 2
    When a mutation carries baseListRevision <base>
    Then the response is <result> and nothing is applied
    Examples:
      | base | result                   |
      | 9    | 409 BASE_VERSION_AHEAD   |
      | 1    | 409 BASE_VERSION_EXPIRED |

  @unit @e2e
  Scenario Outline: Base revision review entry survives reload
    Given a <result> response parks an attempted value for one list and field
    When I reload the app
    Then one entry remains on the Lists screen and on that list page for that list and field
    And the entry has a reason-specific message, "Retry" and "Discard"
    When I choose "Retry"
    Then the attempted field is sent from the current base revision with a new mutationId
    And the entry is settled on success or replaced if it conflicts again
    When I choose "Discard"
    Then the entry is removed and nothing is sent
    Examples:
      | result                   |
      | 409 BASE_VERSION_AHEAD   |
      | 409 BASE_VERSION_EXPIRED |

  @unit @integration
  Scenario: Household isolation
    Given a list of household H2
    When a member of household H1 sends a mutation or a legacy update for it
    Then the response is 403 and the list is unchanged
    When there is no session
    Then the response is 401
    And a body carrying a householdId is ignored

  @unit @integration
  Scenario: Responses expose the new fields
    Then create, mutation, delete and sync list objects contain favorite, color and listRevision

  @unit @e2e
  Scenario: Offline favourite and colour changes
    Given I am offline
    When I add "Costco" to favourites and pick teal
    Then the Lists screen shows the star and tint at once
    When the connection returns
    Then both changes are sent once and device B shows them after it syncs

  @unit
  Scenario: Retry after a transient failure
    Given a queued colour mutation and the server returns 503
    Then the mutation stays queued and is retried with backoff
    When the server recovers
    Then it is delivered exactly once

  @unit
  Scenario: A pull does not overwrite a row with queued changes
    Given "Costco" has a queued colour mutation
    When a pull returns an older colour for "Costco"
    Then the local row keeps the queued value until the outbox settles, then equals the server row

  @unit
  Scenario: A local-only list folds favourite and colour into its create
    Given "Fresh" was created offline and not yet synced
    When I mark it favourite and teal
    Then one create is queued carrying favorite true and color "teal"

  @unit @integration
  Scenario: Migration defaults
    Given a database at migration 0005 with lists
    When migration 0006 runs
    Then every list has favorite 0, color NULL, list_revision 1 and the same version as before
```

```gherkin
Feature: Accessibility of favourites and colours

  @unit @e2e
  Scenario: Keyboard-only favourite and colour
    Given I am on a list page using only the keyboard
    When I open the menu, press ArrowDown to "Add to favourites" and press Enter
    Then the list is a favourite, the menu closes and focus returns to the menu button
    And a polite status says "Added to favourites"
    When I open the menu, move with ArrowDown or End to "Teal" and press Space
    Then the list is teal and focus returns to the menu button
    And Escape on an open menu closes it and returns focus the same way

  @e2e
  Scenario Outline: Contrast on tinted surfaces
    Given the <theme> theme and a list coloured with each of the six colours
    Then list name and count text on the row and the title area have contrast of at least 4.5:1
    And the star, check mark and control borders have at least 3:1
    And the focus ring has at least 3:1 against the tinted and the untinted surface
    Examples:
      | theme |
      | light |
      | dark  |

  @unit
  Scenario: Palette token pairs
    Then theme.test.ts asserts text/surface contrast (4.5:1), distinctness between colours and from the base surface, per theme

  @unit @e2e
  Scenario: Screen reader cues
    Given "Pharmacy" is a favourite and teal
    Then its Lists link name includes "Favourite" and its star glyph is hidden from assistive tech
    And the list page heading's accessible name is "Pharmacy" while the favourite state is available as text outside the heading
    And the picker names each colour as text and marks the selected one as checked

  @e2e
  Scenario: Touch targets and reflow
    Given a 360 px wide viewport in both themes
    Then every new menu control is at least 44 px tall and nothing overflows or is clipped

  @e2e
  Scenario: Forced colours
    Given forced colours are active
    Then rows and the title area use system colours, the star and check mark stay visible, and focus keeps an outline

  @unit @e2e
  Scenario: Existing menus are unchanged
    Then Rename and Delete are the first menu items and behave as before
    And the add-list button, the account menu and the delete confirmation work as before
```
## Test Awareness Matrix

Dev phase = unit tests written by the implementers. QE phase = integration and E2E written by the QE agents; never during `--dev`. E2E is serialized by the parent and is not run locally in this run.

| Category | Required? | Phase | What to test, why, watch out for |
| --- | --- | --- | --- |
| **Unit (backend)** | Required | dev | Shared schemas (`color` allow-list, strict `favorite`, strict non-empty `listChangesSchema`); list rules/journal/mutation service (AC-21 to AC-25, AC-28 to AC-30); route dispatch mutation versus legacy (AC-20); `toShoppingList` and sync mapping (AC-17); journal pruning in the maintenance service. Watch out for both delivery orders per field pair, `updatedAt` unchanged by favourite/colour (AC-22), atomic mutation (AC-27). |
| **Unit (frontend)** | Required | dev | `listsView` grouping and seam (AC-3, AC-4); `ListRow` star, tint, hidden text; `ListTitleBar` menu items, colour group, arrow keys over colour options, focus return, Rename/Delete preserved (AC-11, AC-14); `ListsPage`/`ItemsPage` wiring and `ListRecovery`; `mutations`/`outbox`/`sync-engine` for `updateList` (one mutation per field, queue order, local-only fold, retry, pull not overwriting, delete drop); `listRecovery` (parse, settle, conflicts, blocked entries, one entry per list and field); Dexie v5 upgrade and defaults for cached rows (AC-16); i18n keys. jsdom cannot assert computed colours. |
| **Theme / contrast** | Required | dev (tokens), QE (computed) | `theme.test.ts` token pairs for the six colours in both themes: 4.5:1 text, distinctness (AC-9). Computed row and title colours are checked in the browser in the E2E accessibility run. |
| **API integration** | Required | QE | `api.lists.spec.ts`: response fields, validation paths (AC-18), legacy compatibility (AC-20), replay, reused id, base ahead/expired, delete race 404, atomic duplicate-name rejection, full field-pair grid in both orders, same-field conflicts in both orders, isolation 403/401. `api.sync.spec.ts`: fields and revision in sync. `api.database.spec.ts` / `db/database.test.ts`: migration defaults (AC-15). `api.events.spec.ts`: version event on favourite/colour change. |
| **E2E (Playwright)** | Required | QE | `lists.spec.ts` (grouping, star, all/none, tint, no colour), `items.spec.ts` (menu items, title tint, star), `offline-merge.spec.ts` (two-device merge per pair, offline both orders, same-field conflict both orders with the review entry after reload, keep-current and use-my-value, rejected rename next to favourite/colour, delete race), `sync.spec.ts` (convergence). Keep multi-device cases few: the full grid lives at integration level. |
| **Accessibility (WCAG 2.1 AA)** | Required | QE | `accessibility.spec.ts`, `journeys-accessibility.spec.ts`, `keyboard.spec.ts`: axe on tinted Lists and list page in both themes, keyboard-only flows, status announcement, focus return, 44 px targets, 360 px reflow, forced colours (AC-9 to AC-13). |
| **Translations / i18n** | Required | dev | New `en.ts` keys (menu items, colour names, "Favourite", statuses, review field labels and blocked copy for lists); no hard-coded strings; British "favourite" in copy, `favorite` in the API. |
| **Authorization** | Required | dev (service/route), QE | 403 other household, 401 no session, both roles allowed, household from the session (AC-19). |
| **Security (OWASP)** | Required | dev, QE | Allow-list validation; never put free text into CSS or a `style` attribute (map the key to a class or token); parameterised queries; no request bodies logged; no internals in errors. |
| **Data migration / backward compatibility** | Required | dev (Dexie), QE (SQL) | Migration `0006` on a populated database; Dexie v5 with old rows; legacy `PUT` from an old client; cached client against new server. |
| **Offline / PWA** | Required | dev, QE | Outbox behaviour and retry; no service-worker change expected. |
| **Performance** | Not required | n/a | Household-sized lists, in-memory sort, no new query. |
| **Observability** | Not required | n/a | No new logging requirement. |
| **Visual regression snapshots** | Not required | n/a | Computed-colour and contrast assertions replace screenshots. |

## Assumptions

- ASSUMPTION-1 [D1-D11]: All D-decisions are proposals for human review in the PR, not owner decisions; the owner-approved items are the outcomes listed in "How to read this document".
- ASSUMPTION-2: Owner and member roles may both change favourite and colour; there are no per-user favourites.
- ASSUMPTION-3 [added]: Equal-valued same-field changes are a no-op, not a conflict.
- ASSUMPTION-4 [added]: At most one review entry per list and field; the newest attempted value wins.

## Coordination Decisions

- SQL migration: use `0006`, not `0005`; #48 owns `0005` for item favourite migrations.
- Dexie: use version `v5`, not `v4`; #48 already uses `v4` for item favourites.
- Merge boundaries: keep #47 independently mergeable with #48 and #49. Do not renumber migration or Dexie versions except if actual merge order proves that renumbering is required.
- Owner rules: same-field conflicts keep the server value and preserve the attempted value in "Changes to review" across reload; different-field changes merge independently; a rejected rename remains independent from separately queued favourite or colour changes.
- Preserved rules: offline queued edits, palette and WCAG AA/a11y behavior, delete/base-revision behavior, and existing owner/member household authorization remain as specified in AC-1 to AC-31.
- ASSUMPTION-5 [D6]: A mutation dropped after a delete race creates no review entry, because the list no longer exists.
- ASSUMPTION-6 [D9]: A cached row read with `listRevision` 1 may produce a conflict (never data loss) if mutated before the next pull; the Dexie upgrade clears the cursor to limit this.
- ASSUMPTION-7: A body naming `mutationId`, `baseListRevision` or `changes` is validated as a mutation body; anything else as the legacy body.
- ASSUMPTION-8: The create form is unchanged; new lists start not favourite with no colour.

## Open questions

None blocking. Non-blocking points for the PR reviewers, each with a stated default: (1) Should the colour be announced on the Lists row? Default: no, only the favourite state. (2) Is silence acceptable after delete wins over a queued edit? Default: yes (AC-28). (3) The six colour names and the 1.2:1 tint-distinctness threshold are visual proposals.

## Out of scope

Item favourites (#48); reordering (#49); #42, #43, #46, #52 layouts; per-user favourites or colours; changing Rename/Delete behaviour.

## Discovered requirements (templates; nothing was created)

1. After #49 lands: verify favourites first plus user-defined order inside each group, and that the `listsView` seam was the only ordering change.
2. After #42, #43, #46 and #52 land: regression check of tint, star and menu on their layouts.
3. #48 may reuse the field-level merge pattern for item `favorite`.

## Tracker verdict

**Not needed.** The refined AC and the owner clarification are already on #47 and nothing here contradicts the current AC in `context.md`; the extra detail (accessibility, wire format, tests) is design detail for the PR. No tracker write was made.
