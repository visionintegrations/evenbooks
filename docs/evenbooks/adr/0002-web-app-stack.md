# ADR-0002: Web app stack for `packages/web`

- **Status:** Proposed, 2026-12-12 (Phase 1 web shell, branch `phase1/web-shell`)
- **Deciders:** project owner (visionintegrations), with AI-assisted implementation

## Context

ADR-0001 chose to keep the upstream engine and build a new front end shaped like QuickBooks Online. That front end
(`packages/web`, package `@evenbooks/web`) must:

- reproduce QBO's layout, field order and vocabulary closely (spec: `docs/evenbooks/UX_PARITY_SPEC.md`) with our
  own visual identity;
- be dense and keyboard-friendly (bookkeepers live in grids and forms; spec section 9 shortcuts);
- talk to the engine through its OpenAPI spec (`shared/sdk-ts/openapi.json`) with compile-time checking;
- be maintainable by a small team plus AI agents: mainstream, well-documented libraries, little custom framework.

The upstream UI (`packages/webapp`) uses React 18 + Blueprint.js + Redux + a hand-written fetch layer. It is kept
only until 1.0 (moved to `/classic`), so nothing in the new app depends on it.

## Decision

| Concern      | Choice                                                                                                       | Why                                                                                                                                                                                                                                                                                                                           |
| ------------ | ------------------------------------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Build/dev    | **Vite 7**                                                                                                   | Fast HMR, first-class TS, simple proxy to the engine on :8088. Already used in this monorepo (`shared/email-components`).                                                                                                                                                                                                     |
| UI runtime   | **React 19 + TypeScript (strict, `noUncheckedIndexedAccess`)**                                               | Team and agent familiarity; the engine's types are TS.                                                                                                                                                                                                                                                                        |
| Styling      | **Tailwind CSS v4**, tokens as CSS variables (`src/styles/tokens.css`) mapped with `@theme inline`           | Dense layouts are quick to express; dark mode is a token swap (`.dark` on `<html>`), not a second stylesheet. Components never use raw colours.                                                                                                                                                                               |
| Primitives   | **Radix UI** (via the `radix-ui` package) with **shadcn/ui-style wrappers committed in `src/components/ui`** | Accessible menus, dialogs, popovers, tabs and checkboxes without a component library's look. We own the wrapper code, so the visual identity is ours and upgrades are explicit. Native `<select>` is used where it is enough: it is accessible and gives QBO-style type-ahead for free.                                       |
| Routing      | **TanStack Router** (code-based route tree, `Register` typing)                                               | Fully typed paths and params (`navigate({ to: '/new/$type', params })` is checked), route guards via `beforeLoad`, per-route code splitting with `lazyRouteComponent`. No file-based codegen step to keep the build simple.                                                                                                   |
| Server state | **TanStack Query**                                                                                           | Caching, invalidation after mutations (e.g. bank-feed accept updates the cards and the dashboard). Query definitions live in one place (`src/data/queries.ts`).                                                                                                                                                               |
| Tables       | **TanStack Table** (headless) behind one `DataTable` component                                               | Sorting, selection, column visibility, row expansion (bank feed editor) and paging with our markup, so every list page has QBO's shape (checkbox column, right-aligned money, Action column, First/Previous/1–50 of N/Next/Last pager).                                                                                       |
| Forms        | **React Hook Form + Zod** (`@hookform/resolvers`)                                                            | Large forms with dynamic line grids (`useFieldArray`) stay fast; the Zod schema is the single source of validation and is unit-tested apart from the UI.                                                                                                                                                                      |
| Icons        | **lucide-react**                                                                                             | Neutral open-source icon set (ISC). Avoids anything resembling Intuit's icons.                                                                                                                                                                                                                                                |
| API client   | **openapi-fetch** typed with `paths` from `@bigcapital/sdk-ts` (`shared/sdk-ts/src/schema.ts`)               | Paths, methods and request bodies are checked against the engine's OpenAPI spec at compile time. A middleware adds `authorization: Bearer <token>` and `organization-id`. Only types are imported (path alias `@bigcapital/sdk-ts/schema`), so nothing from the SDK's runtime is bundled and it does not need building first. |
| Tests        | **Vitest + Testing Library** (jsdom); Playwright for screenshots / later e2e                                 | Same runner config style as Vite. Logic (money, QuickMath, terms, P&L subtotals, + New visibility, shortcuts, sign-in mapping) is tested without the DOM; components are tested through roles and labels.                                                                                                                     |
| Lint/format  | ESLint 9 flat config (typescript-eslint, react-hooks) + Prettier                                             | Standard.                                                                                                                                                                                                                                                                                                                     |

### Money in the UI

Amounts are integer cents in the UI (never floats). The engine stays authoritative for every posted figure; the UI
computes live previews (line amounts, discount, tax, totals) with the same rounding rule (half away from zero, per
line) so the numbers a user sees while typing match what will post. `src/lib/money.ts` is unit-tested.

### Identity

Deep indigo primary (`#3730a3`), violet call-to-action (`#7c3aed`, used for "+ New" and the form's primary save
button), teal accent, cool neutrals, an indigo sidebar. Chosen to be unmistakably different from QuickBooks'
green while staying calm and professional. Every text/background pair is AA (ratios are noted in `tokens.css`).
Interim logo: two equal rounded bars ("=": the books balance) plus the "Evenbooks" wordmark.

## Alternatives considered

- **Re-skin the upstream Blueprint.js app.** Rejected in ADR-0001: its information architecture is Zoho-like,
  and Blueprint's look and density are hard to bend to QBO's layout.
- **Next.js / Remix (SSR).** The app is behind a login, data is per-organisation and highly interactive, and the
  engine is a separate API. SSR adds a Node runtime to deploy and secure for little gain. A static SPA served by
  the existing nginx is simpler for self-hosters.
- **MUI / Ant Design / Mantine.** Fast to start, but each has a strong recognisable look and its own theming
  system; matching QBO's density and our identity would mean fighting the library. Headless Radix plus owned
  wrappers gives full control with the accessibility work already done.
- **React Router v7.** Viable; TanStack Router was chosen for end-to-end typed params/search and its integration
  with TanStack Query. Revisit if the router's API churns.
- **Redux Toolkit / RTK Query.** More boilerplate than TanStack Query for a server-state-heavy app; there is
  almost no global client state (theme, session, shell open/closed flags live in small hooks).
- **AG Grid for tables and the line grid.** Powerful but heavy and its community edition lacks some features we
  would want; the invoice grid needs custom behaviour (QuickMath, auto-add row, product fill) that is simpler in
  plain inputs. Revisit for reports with many columns.
- **openapi-typescript-fetch (used by `shared/sdk-ts`).** Works, but openapi-fetch has a smaller API, middleware,
  and better inference from `paths`. Both read the same generated `schema.ts`.

## Consequences

- One more workspace package and its lockfile entries. It does not touch the server or the old webapp.
- The engine serialises responses in snake_case while the generated DTO types are camelCase. Until the SDK is
  regenerated to match the wire format, each API call reads its response through a small normaliser (see
  `src/lib/auth/signin.ts`). This is the main sharp edge to fix in Phase 2.
- Phase 1 screens read in-repo fixtures through `src/mocks/api.ts`; Phase 2 replaces each mock function with an
  engine call without changing the screens (see `packages/web/README.md`).
- The session token is in `localStorage` for now (readable by any script on the origin). Phase 2 should move it to
  an httpOnly cookie once the engine supports cookie auth, and add a CSP.
- Vitest runs from its own `vitest.config.ts` without Vite plugins, because the monorepo hoists an older Vite for
  vitest and sharing plugin objects across Vite majors breaks type-checking.
