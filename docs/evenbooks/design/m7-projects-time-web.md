# M7.2b: Projects, time tracking and labor cost (web)

The web half of M7 item 2. The engine slice (M7.2a, `docs/evenbooks/design/m7-projects-time.md`) added
`/api/ob/projects`, `/api/ob/employees`, `/api/ob/cost-rates`, `/api/ob/time-activities`, `/api/ob/timesheets`
and `/api/ob/project-reports/*`. This slice puts screens on them in `packages/web`, through the `ds()` seam
(`docs/evenbooks/design/m3-web-wiring.md`).

## Screens and routes

| Route             | Layout | Screen                                                                                     |
| ----------------- | ------ | ------------------------------------------------------------------------------------------ |
| `/projects`       | app    | Projects list. Status filter (In progress / Completed / Canceled / All), search, customer. |
| `/projects/$id`   | app    | Project page: header (name, customer, status, dates) and tabs.                             |
| `/time`           | app    | Time entries list. Filters: date range, name, billable status.                             |
| `/time/new`       | form   | Single time activity (full-screen form with the dark footer bar).                          |
| `/time/$id`       | form   | Edit a time activity (billed entries: description only, as the engine locks the rest).     |
| `/time/timesheet` | form   | Weekly timesheet grid.                                                                     |
| `/team`           | app    | Employees list, with the employee drawer (details plus labor cost rates).                  |

Navigation: the Projects, Time and Team hubs in `app/nav.ts` drop `planned`. "+ New" → Employees column: Single
time activity → `/time/new`, Weekly timesheet → `/time/timesheet` (Add contractor stays planned). New project opens
from the list's **New project** button (drawer, `?new=1`).

### Projects list

Columns: Project name, Customer, Status, Start date, End date, Income, Costs, Profit. Income/Costs/Profit come from
`GET /api/ob/project-reports/project-profitability?status=all` (Costs = costs in books + labor cost). Row click opens
the project. Empty state: "No projects yet" with the New project button.

### Project page

- **Overview**: tiles Income, Costs (with the books / labor split), Profit and margin, Unbilled time, Hours, from
  `GET /api/ob/projects/:id/summary`. A note says labor cost is time × cost rate and is not in the books. Status
  actions: Mark completed / Cancel project / Reopen (`POST /:id/status`); Edit opens the project drawer; Delete
  (only offered with the Delete ability; the engine refuses one with transactions, and the message is shown).
- **Transactions**: `GET /api/ob/projects/:id/transactions` (C3 transaction list filtered to the project), shown as
  a table (Date, Type, No., Name, Memo, Account, Amount). Hidden without `Report:read-general-ledger`.
- **Time activity**: the project's entries (`GET /api/ob/time-activities?project_id=`), with Add time.
- **Project reports**: profitability detail (income, costs in books, labor cost, total costs, profit, margin) and
  time by employee for the project (`/api/ob/project-reports/time-activities?project_id=&group_by=worker`).

### New / edit project (drawer)

Field order: Project name, Customer (required, active customers), Start date, End date, Notes, Cost estimate.

### Single time activity

Field order (UX spec 3.18): Name (employees then vendors, one picker), Date, Customer/Project (one combobox:
each customer, with its open projects indented under it), Service (service and non-inventory items), Billable
checkbox + rate per hour (default from the employee's default bill rate, then the item's sell price), "Enter start
and end times" toggle (Start, End, Break) else Time (hh:mm or decimal hours), Description. The footer summary
shows total time and the billable amount, computed with the engine's rule (`hours = round(minutes / 60, 2)`,
`amount = round(hours × rate, 2)`) in integer cents. Footer: Cancel, Delete (edit), Save and new ▾ / Save and close.

### Weekly timesheet

Name, week picker (Previous / This week / Next; the week starts on the company's `week_start` setting). Rows:
Customer/Project, Service, Billable + rate, Description, one cell per day, row total. Footer: day totals and the
week total. Cells take `7:30`, `7.5` or `7h 30m`. Loading reads `GET /api/ob/timesheets?worker_type&worker_id&week_of`
(single entries come back as their own rows); saving sends the whole week to `PUT /api/ob/timesheets`, keeping
each saved cell's id. A cleared saved cell is sent with 0 minutes (the engine deletes it); billed cells are
read-only.

### Employees (Team)

List: Name, Email, Phone, Default bill rate, Status; Active / Inactive / All filter. The drawer: Display name,
First name, Last name, Email, Phone, Default bill rate, Notes; then **Labor cost rates** (rows of Cost rate per hour

- Effective from; add/remove). Make inactive / active from the row menu. Vendors (contractors) have no cost rate:
  their cost reaches projects through bills and expenses (engine decision Q3).

## Data seam

`DataSource` gains: `projects`, `project`, `saveProject`, `setProjectStatus`, `deleteProject`, `projectSummary`,
`projectTransactions`, `projectProfitability`, `projectSettings`, `employees`, `saveEmployee`,
`setEmployeeActive`, `costRates`, `saveCostRates`, `timeActivities`, `timeActivity`, `saveTimeActivity`,
`deleteTimeActivity`, `timesheet`, `saveTimesheet`, `timeReport`. Engine impl `data/engine/projects.ts` (snake_case
wire, camelised by `request()`; money through `toCents` / `centsToNumber`); sample impl `mocks/projects.ts`
(invented names); queries in `data/queries.ts` under the `projects`, `time`, `employees` keys.

## Permissions

`useCan()` with the engine subjects: `Project` (View/Create/Edit/Delete, `view-costs`), `TimeActivity`
(View/Create/Edit/Delete) and `Employee` (`manage-employees`). Without `Project:view-costs` the list shows no
Income/Costs/Profit columns (the profitability report needs it), the Overview shows Income, Unbilled time and
Hours only (the engine omits the cost fields), and the employee drawer hides cost rates. Buttons are hidden when
the role lacks the action; the engine still checks every call.

## Empty and error states

Lists show `Loading`, `LoadError` with Retry, and an empty message with the next action. Form errors from the
engine (`PROJECT_NAME_TAKEN`, `TIME_INVALID_DURATION`, `TIME_ACTIVITY_BILLED`, …) show in the form alert.

## Out of scope (follow-ups)

- Adding billable time to an invoice: the invoice "Add to invoice" drawer is being rebuilt by Team Core (PR #48,
  `ob_billable_charges` with `source_type = 'time'`). The time screens show the billing status and invoice no. only.
- Customer/Project combobox on invoice, expense, bill and journal forms; customer detail Projects tab.
- Project reports in the report centre catalogue (`project-profitability`, `time-activities`, `unbilled-time`).
- Capability gating of the hubs when the engine has no `ob/projects` module (the screens show a load error).
- Projects and time settings in the Settings screen (engine `GET/PUT /api/ob/projects/settings`).

## Tests

- Vitest, pure: duration parsing (hh:mm, decimal, `7h 30m`, start/end/break), billable amount and labor cost
  rounding (20 min @ 100.00 = 0.33 h → 33.00), timesheet grid model (row/day/week totals, payload with ids, cleared
  cells, billed cells), Customer/Project options, project abilities.
- Vitest, stubbed fetch: engine paths, snake_case query params, camelCase bodies, money conversion.
- Vitest, components: projects list, project page tabs and cost hiding, single time form summary, timesheet grid.
- Playwright (sample-data mode, `e2e/projects-time.spec.ts`): projects list → project page; single time entry;
  weekly timesheet with totals.
