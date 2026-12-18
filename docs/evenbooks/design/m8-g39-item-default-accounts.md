# G39 (second half): default accounts for new items (2026-12-15)

Status: design for branch `ws/m8-g39-item-default-accounts`. Gap row G39 in
[m8-classic-readiness.md](m8-classic-readiness.md); the numbering and default-notes half shipped in #120.

## What classic does today

- Classic **Preferences → Items** (`packages/webapp/src/containers/Preferences/Item/ItemPreferencesForm.tsx`) edits
  three account pickers: sell account (income parent types), cost account (expense parent types) and inventory
  account (inventory type).
- The new-item form (`packages/webapp/src/containers/Items/utils.tsx`) copies them into the blank form. The engine
  does not apply them itself: `POST /api/items` takes whatever account ids the client sends.

## Engine: no change

The keys already exist in group `items` (`packages/server/src/constants/metable-options.ts`, type `number`):

| Engine key                              | Web preference           | Seeded at tenant creation |
| --------------------------------------- | ------------------------ | ------------------------- |
| `items` / `preferred_sell_account`      | `itemIncomeAccountId`    | Sales of Product Income   |
| `items` / `preferred_cost_account`      | `itemCostAccountId`      | Cost of Goods Sold        |
| `items` / `preferred_inventory_account` | `itemInventoryAccountId` | Inventory Asset           |

The web reads them with `GET /api/settings` and writes them with `PUT /api/settings` (`{ options: [{ group, key,
value }] }`) through the existing `PREFERENCE_KEYS` table in `packages/web/src/data/engine/settings.ts`. Ids go to
the engine as numbers; an empty choice saves `null`. No upstream file is edited, so `UPSTREAM_DIFF.md` is unchanged.

## Settings section

Settings → Sales → **Products and services** (the section already exists, read-only). It gains three rows and an
Edit button, in this order:

1. **Default income account for products**: active accounts of type income or other income.
2. **Default cost account for inventory items**: active expense, other expense and cost-of-goods-sold accounts.
3. **Default inventory asset account**: active inventory accounts.

Each picker lists the same account types the item form offers for that field (`INCOME_TYPES`, `EXPENSE_TYPES`,
`INVENTORY_TYPES` in `product-schema.ts`), sorted by name, keeping the saved account even if it was made inactive.
A blank choice reads "Choose automatically" and saves `null`. Read mode shows the account name, or "Chosen
automatically" when unset.

## How a new item takes its defaults

`emptyProduct(type, accounts, defaults)` and `changeType(values, type, accounts, defaults)` take the three saved ids.

- A saved id is used only when it names an **active** account of the field's types; otherwise the field falls back
  to today's rule (service income, product income, expense or cost of goods sold, first inventory account).
- Scope, chosen so the seeded values do not change today's service and non-inventory defaults:
  - income account: inventory and non-inventory items. Services keep the service-income rule.
  - cost account: inventory items (also when the type is switched to Inventory). Others keep the expense rule.
  - inventory asset account: inventory items.
- The new-item form waits for the preferences read to settle (data or error) before it builds the blank form, so
  defaults do not flip after it opens. A failed read falls back to today's rule. Editing an existing item never
  touches its accounts.

## Acceptance criteria

1. Settings → Sales → Products and services shows the three defaults and saves them to the engine `items` group.
2. A new inventory item opens with the saved income, cost and inventory accounts.
3. A new non-inventory item opens with the saved income account; a new service keeps the service-income rule.
4. An unset, deleted or inactive saved account falls back to today's default.
5. Sample-data mode works (mock preferences carry the three fields, unset).

## Tests

- Vitest `settings.test`/engine mapping: the three keys map to and from `GET/PUT /api/settings`, ids as numbers.
- Vitest `product-schema.test.ts`: saved defaults win; inactive or wrong-type ids fall back; services ignore the
  income default; `changeType` to inventory takes the saved cost and inventory accounts.
- Vitest `ItemDefaultAccountsSection.test.tsx`: read mode, edit, save sends only the changed keys.
- Playwright `e2e/item-default-accounts.spec.ts`: set the three defaults in Settings, check the engine settings,
  open a new inventory item and see them prefilled; a new service keeps Sales of Service Income.

## Follow-ups

- A separate default income account for services would need a new engine key (a new `ob` setting); not in scope.
