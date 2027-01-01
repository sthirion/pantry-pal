---
name: new-component
description: "React component implementation in the flat components and pages layout. Use when creating a new frontend component."
---

# New Component Implementation Pattern

## Folder Structure

```text
src/pantry-pal.Frontend/src/components/  # Components and their tests, one flat folder
src/pantry-pal.Frontend/src/pages/       # Page-level components
src/pantry-pal.Frontend/src/hooks/       # Custom React hooks (use*.ts)
src/pantry-pal.Frontend/src/services/    # API clients, local data, frontend-only types (*.types.ts)
src/pantry-pal.Frontend/src/styles/      # Plain CSS (global.css, theme.css)
src/pantry-pal.Frontend/src/i18n/        # User-facing strings (en.ts)
```

Types that the API and the frontend share come from `@pantry-pal/shared`.

## Component Pattern

```tsx
// components/ListChip.tsx
import type { ShoppingList } from "@pantry-pal/shared";

interface Props {
  readonly list: ShoppingList;
  readonly onSelect: (listId: string) => void;
}

export function ListChip({ list, onSelect }: Props) {
  return (
    <button type="button" className="button" onClick={() => onSelect(list.id)}>
      {list.name}
    </button>
  );
}
```

## Custom Hook Pattern

Server state goes through TanStack Query with a key from `QUERY_KEYS`. Lists and items are read from the local store instead (see `hooks/useListItems.ts`).

```typescript
// hooks/useMe.ts
import { useQuery } from "@tanstack/react-query";
import { authService } from "../services/authService";
import { QUERY_KEYS } from "../services/queryKeys";

export function useMe() {
  return useQuery({
    queryKey: QUERY_KEYS.me,
    queryFn: authService.getMe,
  });
}
```

## Service Pattern

Services call `apiRequest` and check the response shape with `expectResponse` before using it.

```typescript
// services/vapidKeyService.ts
import { apiRequest } from "./apiClient";
import { expectResponse } from "./invalidResponse";
import type { VapidKeyResponse } from "./notifications.types";

const isVapidKey = (value: unknown): value is VapidKeyResponse =>
  typeof value === "object" &&
  value !== null &&
  "publicKey" in value &&
  typeof value.publicKey === "string" &&
  "applicationServerKeyId" in value &&
  typeof value.applicationServerKeyId === "string";

export const vapidKeyService = {
  getPublicKey: async () =>
    expectResponse(
      await apiRequest<unknown>("/api/notifications/vapid-public-key"),
      isVapidKey,
    ),
};
```

## Unit Test Pattern

```tsx
// components/ListChip.test.tsx
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";
import type { ShoppingList } from "@pantry-pal/shared";
import { ListChip } from "./ListChip";

const list: ShoppingList = {
  id: "list-1",
  name: "Market",
  favorite: false,
  color: null,
  version: 1,
  listRevision: 1,
  updatedAt: "2026-01-01T00:00:00.000Z",
  deletedAt: null,
};

describe("ListChip", () => {
  it("is a button named after the list", () => {
    render(<ListChip list={list} onSelect={vi.fn()} />);

    expect(screen.getByRole("button", { name: "Market" })).toBeVisible();
  });

  it("calls onSelect with the list id when clicked", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<ListChip list={list} onSelect={onSelect} />);

    await user.click(screen.getByRole("button", { name: "Market" }));

    expect(onSelect).toHaveBeenCalledWith("list-1");
  });
});
```

## Implementation Checklist

For every new component, create these files:

```text
1. src/components/{Name}.tsx          ← component (a page goes in src/pages/)
2. src/services/{domain}.types.ts     ← frontend-only types (shared ones go in @pantry-pal/shared)
3. src/hooks/use{Name}.ts             ← hook (if data fetching needed)
4. src/services/{domain}Service.ts    ← service (if new API calls needed)
5. src/components/{Name}.test.tsx     ← unit tests
```

Interactive elements (buttons, links, toggles) have a touch target of at least 44×44 px by default.

## Required Test Coverage Per Component

- [ ] Renders correctly with required props
- [ ] User interaction triggers expected callback
- [ ] Accessibility: ARIA labels, keyboard navigation
- [ ] Loading state renders correctly
- [ ] Error state renders user-friendly message
- [ ] Empty state renders appropriately
