# Story Plan: 46 — Wide-screen layout: lists on the left, open list on the right

## Branch

`feature/46-wide-screen-layout`

## Context

`.github/memorybank/stories/46/context.md` — tracker snapshot. Refined criteria are summarised in `requirements.md`.

## Summary

Add a two-pane layout from 1,024 CSS px: lists on the left, the open list on the right. Narrow screens keep today's one-screen-at-a-time behaviour.

## Design

- Route layout `ListsLayout` wraps `/lists` and `/lists/:listId`. Narrow renders the child route through `Outlet`, so the DOM is unchanged. Wide renders both panes from the URL with `useMatch`.
- `useWideLayout` reads `(min-width: 1024px)` with `useSyncExternalStore`.
- `ListsBrowser` holds the lists body shared by `ListsPage` and the left pane. `OpenList` holds the list body shared by `ItemsPage` and the right pane (`embedded` hides the Back link and the duplicate lists error).
- The right pane is keyed by list id, so switching lists discards transient state as navigation does today.
- `ListRow` gets `selected`: `aria-current="page"`, an inset border and an underlined name.
- `ListTitleBar` gets `showBack`.
- CSS: `.app-scroll:has(.app-main--split)` stops scrolling; `.app-main--split` is a two-column grid at the scroll area's height; each `.split-pane` scrolls on its own.

## Test Strategy

- `useWideLayout.test.ts`: 1,023 and 1,024 px, resize in both directions, cleanup.
- `ListsLayout.test.tsx`: breakpoint, landmarks, unselected `/lists`, direct URL, keyboard switch with focus and announcement, Back and Forward, loading, error and missing states, create, delete, remote delete, wake lock, resizing, axe.
- `ListRow.test.tsx`, `ListTitleBar.test.tsx`, `global.test.ts`: selected row, `showBack`, pane CSS rules.
- Existing `ListsPage` and `ItemsPage` tests stay unchanged and guard the narrow behaviour.

## Out of Scope

Drag and drop, favourites, colours, and the earlier mobile-layout fixes.

## Status

[x] Branch created
[x] Requirements and plan written
[x] Implementation
[x] Unit and integration review gates
[x] E2E coverage written and repeated
