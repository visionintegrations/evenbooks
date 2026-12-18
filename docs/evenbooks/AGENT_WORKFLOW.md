# Agent workflow (read before starting any Evenbooks workstream)

You are implementing one workstream from `docs/evenbooks/ROADMAP.md`. Read these first: `AGENTS.md` (rules and gotchas),
the ROADMAP entry, the matching `GAP_ANALYSIS.md` rows, and the relevant parts of `API_INVENTORY.md` and `UX_PARITY_SPEC.md`.

## Steps

1. **Branch** from up-to-date `main` with a name like `ws/<id>-<slug>`, e.g. `ws/a1-void-and-closing-date`.
2. **Design note:** write `docs/evenbooks/design/<id>-<slug>.md` before coding. Cover:

   - the problem
   - how QuickBooks Online behaves (cite `UX_PARITY_SPEC.md`)
   - data model changes (migrations)
   - API changes (endpoints, DTOs, errors)
   - accounting entries, with worked debit/credit examples
   - edge cases
   - test plan
   - which upstream files you must touch

   Keep it short.

3. **Test-first:**
   - Write failing server tests (Jest, colocated `*.spec.ts` or the server's e2e tests) for every accounting rule, then implement.
   - Server e2e specs share one organization and one Redis, and background jobs an earlier spec queued can post
     while a later spec runs. So a before/after ledger check must never compare an org-wide report for "today"
     (or any range other specs post into). Date the spec's own documents in a year no other spec posts in, and
     compare only that year's journal (`yearJournal()` in `packages/server/test/_utils/ob-projects-helpers.ts`).
     Also check that the snapshot holds the spec's own documents, so it can't pass on an empty report. Grep
     `packages/server/test` for a free year first; specs' own years are noted at the top of each spec.
   - Add checks for the new rules to `scripts/evenbooks/accounting_invariants.py`. Extend its seed if needed and keep every existing check passing.
4. **Where code goes:**
   - New modules go under `packages/server/src/modules/ob/<Name>/` (NestJS module registered in `App.module.ts`).
   - Prefer extending engine modules through events, subscribers and new services over editing them.
   - When you must edit an upstream file, keep the edit minimal and add a row to `docs/evenbooks/UPSTREAM_DIFF.md`.
   - Tenant DB migrations follow the engine's Knex migration conventions (see `docs/evenbooks/upstream/AGENTS.bigcapital.md`).
5. **Verify for real.** Run all of these before you report done:

   - targeted unit tests, the server package's typecheck, lint and prettier on changed files
   - build the server Docker image from git:

     ```bash
     git archive HEAD | docker build -f packages/server/Dockerfile -t evenbooks/server:<branch> -
     ```

   - run the stack using `docker-compose.evenbooks.yml` with `EVENBOOKS_SERVER_IMAGE=evenbooks/server:<branch>`, then:

     ```bash
     python scripts/evenbooks/accounting_invariants.py http://localhost:8088
     ```

     Each org build is waited for up to `EVENBOOKS_BUILD_TIMEOUT_MIN` minutes (default 30); raise it on a busy shared stack.
     The stack proxy listens on 127.0.0.1:8088 per `.env`. The containers are shared: coordinate by not recreating
     `mysql`/`redis`, and only recreate `server`. Restore `evenbooks/server:dev` when finished.

   - exercise your endpoints with curl/python against the live stack.

6. **Commit** in logical Conventional Commits (`feat(server): …`), using the repo's commit identity (the project
   noreply address set in the local git config). End every message with the `Co-Authored-By:` trailer your harness
   specifies.

   Add files by path. Never use `git add -A`, never bypass hooks, and never push: the orchestrator pushes the
   branch and opens the PR after reading your report.

7. **Report back** (max 30 lines):
   - branch and commits
   - what was built
   - verification evidence with numbers
   - upstream files touched
   - open questions and known gaps
   - what the reviewer should scrutinise

## Rules that override convenience

- Accounting correctness beats speed. Every posted transaction balances, and voids/reversals keep the audit trail.
- Never name real companies other than Evenbooks, Bigcapital, Intuit and QuickBooks. Fixtures use invented names.
- No secrets in code or logs. Third-party calls only to sandbox endpoints.
- If you are blocked by something that needs a human (credentials, a paid service, a product decision with no
  sensible default), stop and say so clearly. Don't fake it.
- Two failed fix attempts on the same problem means you stop and report, with what you tried.
