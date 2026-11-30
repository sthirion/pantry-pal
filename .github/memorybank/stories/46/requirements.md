# Story 46 Requirements: Wide-Screen Layout

## Source and Scope

Frontend-only story. The refined criteria in `context.md` replace the original acceptance criteria and the implementation-note sentence about showing the first list. Out of scope: drag and drop, favourites, colours, backend changes.

The story builds on #42 (fixed header and sticky list title) and must coexist with #44 (selected list's actions menu) and #52 (compact controls, back arrow) in either delivery order. Both are already on this branch.

## Requirements

### REQ-WIDE-001: Breakpoint

- Requirement: At viewport widths of at least 1,024 CSS px (inclusive) the lists show on the left and the open list on the right. Below 1,024 px the app behaves as before, one screen at a time.
- Priority: Must

### REQ-WIDE-002: Independent scrolling

- Requirement: Each wide pane scrolls on its own. The app header and the compact sync summary stay fixed. Larger alerts scroll with the content.
- Priority: Must

### REQ-WIDE-003: Selection and URL

- Requirement: Selecting a list updates the URL and the right pane without a page reload. Opening or refreshing `/lists/<id>` selects that list. Back and Forward move between selections. At wide `/lists` nothing is selected and the right pane shows "Select a list" and "Select a list to see its items."
- Priority: Must

### REQ-WIDE-004: Back link

- Requirement: Wide screens hide the control named "Back to lists" in every state: loading, error, not found, and loaded. Narrow screens keep it. Leaving a list page releases its wake lock.
- Priority: Must

### REQ-WIDE-005: Landmarks and focus

- Requirement: One `main` landmark contains two named regions, "Lists" and "Open list", each with a heading. The selected list shows more than colour and is marked `aria-current="page"`. A keyboard user selecting a list keeps focus on its link, and a polite live region announces "Showing list <name>". A list opened from a direct URL is not announced.
- Priority: Must

### REQ-WIDE-006: Existing interactions

- Requirement: List creation, live counts and item interactions are unchanged. The selected list's actions menu (#44) renames and deletes. Deleting the selected list returns to `/lists` without selecting another and moves focus to the "Lists" heading. When another member deletes the selected list, the URL stays and "This list no longer exists." shows.
- Priority: Must

### REQ-WIDE-007: States

- Requirement: While lists load, a loading status shows without an empty-state flash. A load failure shows an error alert. With no lists the empty-household state and create form show. Loading, error and no-lists states never select a list or redirect. Nothing from another household is shown.
- Priority: Must

### REQ-WIDE-008: Resizing

- Requirement: Resizing across the breakpoint keeps the URL, list data and sign-in state.
- Priority: Must

## Decisions on open questions

- Placeholder copy for no-lists and unselected states: the "Select a list" pair applies whenever no list is open, including loading, error and no lists.
- Announcement wording: "Showing list <name>".
- Focus after the selected list is deleted: the "Lists" heading in the left pane.
- Switching lists discards unsent text and other transient state, as navigating between lists does today.
- No skip links are added. The signed-in line stays in the app header.
- Shell alerts render at the top of the left pane, which is always present.
- Resizing across the breakpoint remounts the pane contents, so an open create-list draft is not kept.
