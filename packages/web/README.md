# @evenbooks/web

The Evenbooks web app: a front end a QuickBooks Online user recognises at once (same navigation, "+ New" menu,
form field order, list columns and report names), with Evenbooks' own visual identity. It talks to the Evenbooks
engine (`packages/server`) through the engine's OpenAPI spec.

Status: **Phase 1 web shell + mockups.** The app shell, sign-in and five of the spec's top-15 screens are built
as real components. The screens read **sample data** from an in-repo mock layer; Phase 2 wires them to the engine.

- Spec: [`docs/evenbooks/UX_PARITY_SPEC.md`](../../docs/evenbooks/UX_PARITY_SPEC.md)
- Stack decision: [`docs/evenbooks/adr/0002-web-app-stack.md`](../../docs/evenbooks/adr/0002-web-app-stack.md)
- Screenshots: [`docs/evenbooks/screenshots/phase1/`](../../docs/evenbooks/screenshots/phase1/)

## Run it

```bash
pnpm install                       # from the repo root
pnpm dev:web                       # or: pnpm --filter @evenbooks/web dev  → http://localhost:5180
```

On the login page either sign in with an engine account (the engine must be on `http://localhost:8088`; override
with `EVENBOOKS_API_URL`) or click **Explore with sample data** (no server needed).

| Script                    | What it does                                           |
| ------------------------- | ------------------------------------------------------ |
| `dev`                     | Vite dev server on :5180, proxies `/api` to the engine |
| `build`                   | Type-check (`tsc -b`) then production build to `dist/` |
| `typecheck`               | `tsc -b --noEmit`                                      |
| `lint`                    | ESLint (flat config)                                   |
| `test`                    | Vitest once (`test:watch` to watch)                    |
| `format` / `format:check` | Prettier                                               |

Environment: "+ New" items the engine does not support yet are hidden by default (spec 2.3). Set
`VITE_SHOW_PLANNED=true` (e.g. `VITE_SHOW_PLANNED=true pnpm dev`) to show them with a "Soon" tag, as in the Phase 1
mockups and screenshots, so reviewers see the full QBO layout.

## Architecture

```
src/
  main.tsx                 providers: TanStack Query, shortcuts, toasts, router
  router.tsx               typed route tree + guards (code-split per screen)
  app/                     the shell: Sidebar, TopBar, NewMenu, GearMenu, HelpPanel, ShortcutsDialog,
                           nav.ts (left-nav structure, spec 1.3), new-menu.ts (+ New items, spec 2.1/2.3)
  components/ui/           shadcn/ui-style wrappers over Radix (button, input, dialog/sheet, dropdown, popover,
                           tabs, checkbox, combobox, data-table, toast, badge/card/kbd/money)
  components/brand/        Evenbooks logo (two equal bars + wordmark)
  features/<screen>/       one folder per screen: page component + pure logic + tests
  data/queries.ts          every TanStack Query definition (keys + queryFn)
  mocks/                   MOCK DATA LAYER: api.ts (async functions) + fixtures/ (invented sample data)
  lib/                     money, dates, quickmath, theme, session, API client, shortcut registry
  styles/                  tokens.css (design tokens, light + dark) and index.css (Tailwind + token mapping)
```

### Shell

- **Left nav** follows spec 0.1/1.3: "+ New", then the fixed rail (Bookmarks, Home, Reports, All apps), then the
  pinned hubs (Accounting, Sales & Get Paid, Customer Hub, Expenses & Bills) **expanded** with sub-pages visible,
  then the other hubs under "More apps". Hubs collapse individually; the whole rail collapses to icons. Both are
  remembered per browser.
- **Top bar**: company switcher, global search (contacts, pages, reports; `Ctrl+Alt+F`), "Sample data" badge, gear
  mega-menu (four columns, spec 1.2), help panel, notifications, user menu (profile, MFA, theme, shortcuts, sign out).
- **"+ New"**: the classic four columns (Customers / Vendors / Employees / Other) in spec order, a search box, Show
  more / Show less (remembered), shortcut hints on hover. Opens with `Ctrl+Alt+N`.
- **Transaction forms** render full-screen outside the shell (QBO slides forms over the page) with the sticky dark
  footer bar.

### Data: mock vs real

Every screen reads data through **`src/data/queries.ts`**, whose `queryFn`s call **`src/mocks/api.ts`** in Phase 1.
`mocks/api.ts` functions are async and return plain objects in the shape the screen needs, with an in-memory
store so mutations (accepting a bank transaction, saving an invoice) behave realistically until reload. Fixture
names are invented; amounts are integer cents.

To wire a screen to the engine in Phase 2:

1. Write the engine call with the typed client: `const { data } = await api.GET('/api/customers', { params })`.
   Paths and bodies are type-checked against `shared/sdk-ts/src/schema.ts`.
2. Map the response to the screen's type (note: the engine sends **snake_case** keys although the generated
   types are camelCase; see `src/lib/auth/signin.ts` for the pattern).
3. Swap the `queryFn` in `data/queries.ts`. The screen does not change. Remove the fixture when nothing uses it.

The **API client** (`src/lib/api/client.ts`) is `openapi-fetch` typed with the SDK's `paths`. A middleware adds
`authorization: Bearer <token>` and `organization-id` for API sessions, and signs the user out on a 401.

**Auth**: `POST /api/auth/signin` → `access_token`, `organization_id` → stored in `localStorage`
(`evenbooks.session`). The `app` and `form` layout routes redirect to `/login?redirect=…` without a session.
Sign-in with two-step verification is not supported yet (the user gets a clear message).

## Conventions

- **Vocabulary is QBO's** (spec section 10): "Customers", "Products & services", "Receive payment", "Bank
  transactions", "For review", "Categorized", "Excluded", "Profit and Loss". Our own words for descriptions; never
  copy Intuit text, artwork, icons or colours. Where QBO says "In QuickBooks" we say "In Evenbooks".
- **Money**: integer cents; format with `formatMoney`; render in `<Money>` or with the `num` class (tabular
  numerals, right-aligned). Line amounts round half away from zero, per line, like the engine.
- **Colours** only through tokens (`bg-surface`, `text-muted`, `bg-primary`, `text-danger`, …). Never raw hex in
  components. New tokens go in `styles/tokens.css` (both themes) and `styles/index.css`.
- **Accessibility**: every control has a label (visible or `aria-label`), menus/dialogs come from Radix, focus is
  visible, colour is never the only signal. Check contrast for new token pairs (AA).
- **Logic out of components**: anything with rules (totals, due dates, report subtotals, menu visibility) lives in
  a pure module with a `*.test.ts` next to it.
- **Shortcuts**: add the definition to `lib/shortcuts/registry.ts` (it then appears in the `Ctrl+Alt+?` dialog),
  then wire it with `useShortcutHandler(id, handler)`. Forms pass priority `1` so their meaning wins inside a form
  (e.g. `Ctrl+Alt+X` = cancel).
- Mark anything not backed by the engine as sample data (the top-bar badge covers the shell; forms show their own).

## Adding a screen

1. Create `src/features/<name>/<Name>Page.tsx` (and pure logic + tests beside it).
2. Add fixtures to `src/mocks/fixtures/` and a function to `src/mocks/api.ts`, then a query in `src/data/queries.ts`.
3. Register the route in `src/router.tsx` under the `app` layout (or `form` for full-screen transaction forms)
   with `lazyRouteComponent`.
4. Point the nav entry in `src/app/nav.ts` (or the "+ New" item in `src/app/new-menu.ts`) at the route and drop
   its `planned` / `available: false` flag.
5. Follow the spec section for field order, columns and labels; add a screenshot under
   `docs/evenbooks/screenshots/`.

## Known gaps (Phase 1)

- All five screens use sample data; only sign-in calls the engine.
- Invoice grid: drag-to-reorder rows, Class/Location columns, the "Add to invoice" drawer, shipping/deposit lines,
  "Make recurring", "Customize" and print/preview are visual only.
- P&L: "Display columns by" months/quarters, filters and drill-down are visual only; Total and the compare
  columns work.
- Bank transactions: Split, rules, "Find other records" and file upload are visual only.
- Bookmarks, pinning/customising hubs, the classic-menu layout preference and Advanced search are not built.
