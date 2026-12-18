# AGENTS.md: Evenbooks

Evenbooks is an open-source (AGPL-3.0) accounting platform. Its goal: **a QuickBooks Online user switches
without learning a new product.** It is a fork of Bigcapital.

- Product plan and phases: `docs/evenbooks/PLAN.md`
- Full brief: `docs/evenbooks/BUILD_PROMPT.md`
- Decisions: `docs/evenbooks/adr/`

## Layout and ownership

| Path                                           | Owner           | Notes                                                                                                                      |
| ---------------------------------------------- | --------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `packages/server`                              | upstream engine | NestJS API. Edit upstream files only when unavoidable.                                                                     |
| `packages/server/src/modules/ob/`              | **Evenbooks**   | New server modules (create it when the first module lands).                                                                |
| `packages/web`                                 | **Evenbooks**   | New QuickBooks-familiar web app (`@evenbooks/web`; Phase 1 shell + mockups on sample data). Read `packages/web/README.md`. |
| `packages/webapp`                              | upstream        | Old UI, served at `/classic` (image built for `/classic/`). Removed at 1.0. Don't invest in it beyond the rebrand.         |
| `scripts/evenbooks/`                           | **Evenbooks**   | `rebrand.py` (idempotent; re-run after upstream syncs), `accounting_invariants.py`, `backup.py`/`restore.py`.              |
| `docs/evenbooks/`                              | **Evenbooks**   | Plan, ADRs, upstream diff log, parity spec.                                                                                |
| `docs/evenbooks/upstream/AGENTS.bigcapital.md` | upstream        | **Read this for engine dev setup, commands and conventions.**                                                              |

## Non-negotiable rules

1. **Accounting correctness first.**
   - Money is stored as fixed decimals, never floats.
   - Every posted transaction balances.
   - Posted entries are voided or reversed, never hard-deleted.
   - Every new accounting rule gets a test first, plus a check in `scripts/evenbooks/accounting_invariants.py`.
2. **Never claim done without running it.** Run the targeted tests, the e2e suite and the invariant script against a live stack.
3. **Upstream discipline.** Prefer new modules over editing upstream files. Every upstream file you edit gets a
   line in `docs/evenbooks/UPSTREAM_DIFF.md`. Keep internal identifiers (`@bigcapital/*` packages, `bigcapital_*`
   DB names, env var names) unchanged. Only user-visible text is rebranded, via `scripts/evenbooks/rebrand.py`.
4. **Familiarity, not trade dress.** Match QuickBooks Online's workflow, layout, field order and vocabulary. Never
   use Intuit/QuickBooks logos, icons, colors or copied artwork/text. "QuickBooks" appears only in factual
   compatibility/migration wording.
5. **Secrets** live in `.env` or a secret store, never in git. Third-party telemetry (PostHog, New Relic) stays off
   unless an operator sets keys.
6. **Git:** feature branches and PRs into `main`. Never commit directly to `main`. Never `git add -A` blindly:
   untracked files may be the maintainer's. Commit identity for this repo is the `visionintegrations` noreply address.
7. **Commits:** Conventional Commits (`feat:`, `fix:`, `docs:`, `test:`, `chore:`, `refactor:`, optional scope), checked by
   commitlint. The pre-commit hook runs Prettier on staged files only, so run `pnpm install` once per checkout first.
   Never bypass hooks.

## Known gotchas

- **Case-colliding paths:** upstream tracks `modules/ee/Workspaces/` beside `modules/EE/`. Evenbooks moved it into
  `modules/EE/Workspaces/` (see UPSTREAM_DIFF) so Windows/macOS checkouts build. After an upstream sync, check
  again with `git ls-files | tr A-Z a-z | sort | uniq -d` (and the same check on directories).
- **Prettier versions differ per package** (web 3.10.x, server/webapp 3.3.x; the root one is undeclared). Format by hand
  with `pnpm -C packages/<pkg> exec prettier`, never the root binary. The pre-commit hook already does this.
- **Known upstream e2e failures:** see `docs/evenbooks/KNOWN_ISSUES.md`. Don't spend time on them unless your change touches that area.

## Quick commands

- Engine dev setup (pnpm, Node 22 via `.nvmrc`, docker deps): see `docs/evenbooks/upstream/AGENTS.bigcapital.md`.
- Full stack in Docker: see `README.md`.
- Invariants: `python scripts/evenbooks/accounting_invariants.py <api_base>`.
- Re-apply branding after an upstream merge: `python scripts/evenbooks/rebrand.py`.
