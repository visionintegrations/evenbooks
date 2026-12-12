# Upstream diff log

Every change Evenbooks makes to a file that exists upstream (Bigcapital) is listed here. New Evenbooks-owned
files are not listed.

## Upstream sync procedure (monthly, or when upstream ships a fix we need)

1. `git fetch upstream && git checkout -b sync/upstream-YYYY-MM main && git merge upstream/develop`
2. Resolve conflicts using this log as the guide.
3. `python scripts/evenbooks/rebrand.py` (idempotent) and review its output.
4. Rebuild, then run the server tests, e2e and `scripts/evenbooks/accounting_invariants.py`.
5. Open a PR titled "Sync upstream YYYY-MM" and note any new `modules/EE/` changes.

## Changes

| Date | File(s) | Change | Why |
|---|---|---|---|
| 2026-12-12 | `README.md`, `AGENTS.md` | Moved to `docs/evenbooks/upstream/`, replaced with Evenbooks versions | Product identity |
| 2026-12-12 | `.github/workflows/build-deploy-container.yml`, `build-deploy-develop-container.yaml` | Deleted | Published to upstream's Docker Hub. Evenbooks will publish to GHCR later. |
| 2026-12-12 | `.github/workflows/e2e.yml` | Added the "Evenbooks accounting invariants" step (after Playwright) and a `scripts/evenbooks/**` path trigger | Invariants run in CI |
| 2026-12-12 | 22 files (webapp lang JSON, `index.html`, `constants/app.tsx`, `routes.ts`, `footerLinks.tsx`; server two-factor/Plaid config defaults, auth/invite mail subjects, `static/mail/*.html`; shared email/PDF sample company names) | User-visible "Bigcapital" text becomes "Evenbooks", and docs/community links point to the Evenbooks repo | Rebrand, applied by `scripts/evenbooks/rebrand.py` |
| 2026-12-12 | `packages/server/src/modules/Auth/two-factor/WebAuthn.service.ts` | Passkey relying-party fallback name becomes Evenbooks (via `rebrand.py`) | Shown in browser passkey prompts |
| 2026-12-12 | `e2e/cashflow-accounts.spec.ts` | Expected column header follows the rebranded translation (via `rebrand.py`) | Keeps e2e green after the rebrand |
| 2026-12-12 | `.github/workflows/e2e.yml` | Added `permissions: contents: read`; `NODE_OPTIONS=--max-old-space-size=6144` on the build step; `id: start_server` | Least-privilege token; the build OOMs on private-repo runners; invariants run only when the server started |
| 2026-12-12 | `packages/webapp/src/components/Icon/index.tsx` | Brand icon names (`bigcapital`, `bigcapital-alt`, `mini-bigcapital`) render the new `EvenbooksWordmark` component | One interception point for every logo usage |
| 2026-12-12 | `packages/webapp/src/components/Icons/BigcapitalAlt.tsx` | Body replaced with `EvenbooksWordmark` (export name kept) | Logo on the auth pages |
| 2026-12-12 | `packages/webapp/public/manifest.json` | App name set to Evenbooks (via `rebrand.py`) | PWA install name |

## Known remaining upstream branding (Phase 1, with the design system)

- Interim wordmark only: the final logo, favicon (`/favicons/*`, `public/bigcapital.svg`, `logo192/512.png`) and the email logo
  `packages/server/static/images/bigcapital.png`.
- Generated SDK/OpenAPI titles in `shared/sdk-ts` (regenerated from the server).
- Case-colliding upstream paths `modules/EE/` vs `modules/ee/` (see AGENTS.md "Known gotchas"). Report upstream.
