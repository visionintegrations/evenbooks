# M7-3c purchase orders: handover (2026-12-14)

Branch `ws/m7-3c-purchase-orders`, stacked on `ws/m7-3b-billable`. Spec: `m7-po-1099-mileage.md`, section M7-3c, plus
its "Implementation decisions (M7-3c)" list and Risks item 14.

## Done

- Server `modules/ob/PurchaseOrders`: migration `20261222120000_ob_purchase_orders.ts` (has run on slot 3; never rename),
  PO CRUD, auto-numbering (1001...), manual close/re-open (whole PO or lines, audit-logged), Open Purchase Orders report,
  `/ob/bills` and `/ob/expenses` create/edit wrappers that receive PO lines, linked-PO endpoints, receipts recomputed
  from `ob_purchase_order_receipts`, re-open on void/delete, re-match on plain engine edits.
- Security: (a) a body with `purchase_order_lines`, or an `/ob` edit that would change or remove existing receipts,
  needs Bill `Edit` (the PO permission). (b) delete/void/plain-route edits releasing receipts is an accepted risk,
  written as Risks item 14 (including the edge that a plain edit can raise a kept receipt).
- Web (`packages/web`): PO list and form, Add-to-bill drawer on bill/expense/check, linked-PO notes, PO rows and filter
  in the expense list, vendor and New menu entries, Open Purchase Order List report, feature detection.
- Invariants: M7-3c section in `accounting_invariants.py`.

## Test results

- Server unit `PurchaseOrders.utils.spec.ts`: 11/11 pass. Server tsc and eslint clean.
- Invariants on slot 3 (image `m73c-po`, deployed WITHOUT `--migrate` because slot 3 already has the unmerged
  `20261220120000_ob_vendor_1099` and `_ob_projects_time` migrations; a fresh org was used): 572/572 pass, 18 of them M7-3c.
- Web: tsc clean; vitest 68/68 on touched files (the web agent reported the full suite 624/624); prettier clean.
- Server Jest e2e (2026-12-14, slot 3, image `m73c-po2`, fresh org, socat method): `ob-billables` 13/13 then
  `ob-purchase-orders` 11/11 in one run (24/24). The PO failures were a fixture bug: the spec created items with fixed
  account ids, and 1008 is Accounts Payable in a fresh org (Inventory Asset is 1007), so the inventory item was never
  created. The spec now looks up the income, cost-of-goods-sold and inventory accounts by type and asserts the item
  create (201). No feature bug was found.
  - `ob-billables` on this branch still has the same 1008 bug; it is fixed on `ws/m7-3b-billable` (788f362bd) and arrives
    with the rebase. The 24/24 run applied that one-line fix locally (not committed here). `ob-billables` also leaves
    the billable feature on, so it fails on a second run against the same org (3b spec isolation, not PO).
- Invariants re-run 2026-12-14 on slot 3 (image `m73c-po2`, branch copy via `--worktree`): 572/572 pass, 18 of them
  M7-3c. Server unit 11/11, server tsc and eslint clean, web tsc clean, vitest 117/117 on the 13 branch test files,
  prettier clean on the touched web files.
- Web Playwright `e2e/purchase-orders.spec.ts`: not run (optional; CI now runs packages/web Playwright).

## Left

- `shared/sdk-ts/openapi.json` and `src/schema.ts` regenerated with `pnpm run generate:sdk-types` (offline, the env block
  from `generate-openapi.yml`), in its own commit. It also picks up 3b and earlier `/ob` endpoints that the base branch
  never regenerated; if the rebase conflicts there, regenerate again rather than merging by hand.
- Web deviations: added PO lines are read-only on the bill (remove and re-add to change); no per-line close on the PO
  form; PO email/PDF deferred (spec).

## Slot and lock state

Slot 3 restored to `evenbooks/server:dev` (without `--migrate`) and released; build lock not held; image tags `m73c-po` and
`m73c-po2` removed.
