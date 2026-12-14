# M7.4e Scheduled reports (engine)

Roadmap Milestone 7, item 4e; gap row R2 ("schedule, email"). Draft and binding decisions: the M7 item 4 design
draft, section "M7.4e Scheduled reports" and Decisions 2 (recipients). This pass is engine only; the web
"Set email schedule" form and the Email column of the Custom reports list come next.

## Problem

A switching user expects to have a saved report emailed on a repeat (daily, weekly, twice a month, monthly), with
To/Cc, subject, note, and a PDF and/or spreadsheet attachment, plus Pause, Edit and Send now. A recurring email of
the books to any address is a data-exfiltration path, so recipients are restricted and every send is audited.

## Data model (tenant migration `20261225120000_ob_report_schedules`)

- `ob_report_schedules`: `saved_report_id` (no FK, so deleting a saved report keeps working; its schedules then
  skip and end), `repeat_type` (`daily|weekly|semi_monthly|monthly`), `every_n`, `weekday`, `day_of_month`,
  `second_day`, `start_date`, `next_run_date`, `end_type` (`none|on_date|after_n`), `end_date`, `end_after`,
  `remaining_runs`, `to_recipients`/`cc_recipients` (JSON, ≤ 25 each), `subject`, `note`, `attach_pdf`,
  `attach_xlsx`, `body_table`, `run_as_user_id`, `status` (`active|paused|ended`), `last_run_at`, `last_status`,
  `last_error`. Column names avoid the MySQL reserved words `repeat` and `to`; the API keeps `repeat`, `to`, `cc`.
- `ob_report_schedule_runs`: unique (`schedule_id`, `run_key`) is the send claim (AR7). `run_key` is the run date for
  scheduled sends and `manual:<uuid>` for Send now. Status `sending` → `sent|failed|skipped`; `error`,
  `recipients`, `rejected_recipients`, `period_from/to`, `attachment_bytes`, `triggered_by`, `sent_at`. Kept forever.
- Setting `ob_report_schedules.allowed_domains` (JSON list, empty by default).

## API (`/api/ob/report-schedules`, all need the new Report ability `schedule-reports`)

| Method         | Path                        | Notes                                                                                                                                              |
| -------------- | --------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------ |
| GET/PUT        | `/settings`                 | allowed domains (PUT admin only, audit-logged) + schedulable report types                                                                          |
| GET/POST       | `/`                         | list (`include_ended=true`), create                                                                                                                |
| GET/PUT/DELETE | `/:id`                      | edit = owner or admin (editor becomes owner); delete = end, runs kept                                                                              |
| POST           | `/:id/pause`, `/:id/resume` | resume restarts from today (missed dates skipped)                                                                                                  |
| POST           | `/:id/send-now`             | to the caller only (as the caller), or `to_recipients=true` (owner/admin, as the owner)                                                            |
| GET            | `/:id/runs`                 | latest 100                                                                                                                                         |
| GET            | `/:id/preview?format=xlsx   | pdf&as_of=`                                                                                                                                        | the exact attachment a run on `as_of` builds, for the caller |
| POST           | `/run-due {as_of}`          | dev/test only: `OB_REPORT_SCHEDULE_TEST_CLOCK=true` (+ `_ALLOW_PROD=true` under NODE_ENV=production; boot refuses otherwise); admin only; else 404 |

Errors (400 unless noted): `RECIPIENT_NOT_ALLOWED` / `RECIPIENT_INVALID` (payload lists the addresses),
`RECIPIENTS_REQUIRED`, `RECIPIENTS_TOO_MANY`, `REPORT_TYPE_NOT_SCHEDULABLE`, `REPORT_PERIOD_UNSUPPORTED`,
`REPEAT_INVALID`, `START_DATE_INVALID`, `END_INVALID`, `FORMAT_REQUIRED`, `SUBJECT_INVALID`, `NOTE_TOO_LONG`,
`SCHEDULE_LIMIT_REACHED` (100 per org), `SCHEDULE_ENDED`, `ALLOWED_DOMAIN_INVALID`, `SCHEDULE_NOT_FOUND` (404).

## Rules

- **Recipients (Decision 2).** Allowed = active users who joined the organization, or an address whose domain is
  exactly on the allow-list (no subdomain match). Checked at save (any refused address refuses the save) and at
  send (refused addresses are dropped, recorded on the run and audit-logged; with nobody left the run fails
  `RECIPIENTS_NOT_ALLOWED`). Subjects fold line breaks, so no header can be injected; the body escapes all text.
- **Run as the owner.** The report renders with `run_as_user_id`'s role. Inactive owner → `skipped OWNER_NOT_ACTIVE`;
  lost report or `schedule-reports` ability → `skipped OWNER_NOT_AUTHORISED`; both pause the schedule until an
  authorised user edits and saves it, which makes them the owner. Resume keeps the owner. Audit rows for
  sends carry `kind` (scheduled/manual) and `triggeredBy` (the caller's user id, or `scheduler`). Saved report deleted → `skipped`, schedule ends.
- **Private saved reports (M7.4d).** A schedule honours `canViewSavedReport`: create/edit refuse another user's
  private report with `SAVED_REPORT_REQUIRED` (same as a missing one); list/get return `reportName: null` for a
  report the caller can't see; preview and send now answer `404 SAVED_REPORT_NOT_FOUND`. A scheduled run checks
  the owner: a report made private by someone else → `skipped REPORT_NOT_VISIBLE`, schedule pauses. This is an
  access rule, not an accounting rule, so it has no `accounting_invariants.py` check (unit specs cover it).
- **No resurrection.** The post-run advance is conditional (`status = active` and `next_run_date` = the run date);
  a schedule paused, ended or edited mid-send only gets `last_run_at/last_status/last_error` (and a sent email
  still decrements "end after n" unless an edit reset the counter).
- **Period.** The saved report's preset is resolved on the actual send date in the org timezone (a late run uses the day it sends) and fiscal year ("Last
  month" = the month before the send). Presets: the web viewer list minus open-ended/future ones (`all`,
  `since_*`, `next_*`); custom fixed dates are kept. As-of reports use the end date.
- **Idempotency (AR7).** Claim row first, then render and send, then update. A duplicate claim sends nothing and
  moves the schedule to its next unclaimed date. Resume and recurrence edits never pick a date that already has
  a run row. An exception after the claim fails the run `RUN_INTERRUPTED`; a crash leaves `sending`, never a
  second email, and the next scan marks a `sending` row older than an hour `RUN_INTERRUPTED` and moves on.
  A failed send is not retried. Missed dates are not replayed: one email, then the next
  date after today. "End after n" counts sent emails only.
- **Non-posting (AR1).** Nothing here writes `accounts_transactions`.
- SMTP not configured → `failed MAIL_NOT_CONFIGURED`, schedule stays active. Attachments + body ≤ 10 MB.
- **Audit.** `report_schedule_created|edited|paused|resumed|ended|sent|send_failed|skipped|recipients_rejected`,
  `report_schedule_allowed_domains_changed`, subject `ReportSchedule`.

## Report kinds (registry)

`reportKinds.ts` maps a saved `report_type` to the engine "application" service (resolved through `ModuleRef`, so no
upstream module export changes), its read ability, as-of flag and query builder. v1: `profit-and-loss`,
`profit-and-loss-by-month`, `balance-sheet`, `trial-balance`, `statement-of-cash-flows`, `ar-aging-summary`,
`ap-aging-summary`. M7.4d (custom builder) and M7.4c (budget vs actual) each add one `registerReportKind` entry.

## Scheduler

B4 pattern: BullMQ repeatable scan every 10 minutes → one job per tenant (bucketed job id) → `runDue()` as the
org owner; each schedule then renders as its own owner.

## Tests

- Jest unit: `schedule.spec` (month end, leap Feb, semi-monthly, every n, DST), `period.spec`, `recipients.spec`,
  `scheduleInput.spec`, `emailBody.spec`, `testClock.spec`, `ReportScheduleRunner.service.spec` (duplicate claim
  sends once, send-time recipient drop, nobody left, SMTP off, owner inactive → paused, end after n, no replay,
  audit row).
- e2e `test/ob-report-schedules.e2e-spec.ts` with a capture mailer: external refused, double run-due → one email
  and one run row, XLSX NET INCOME = live P&L, TB unchanged, pause, allow-list add/remove, send-now variants, end.
- Invariants `m74e_recipient_policy`, `m74e_attachment_totals_match_report`, `m74e_schedule_send_once` (skipped
  without the test clock), `m74e_schedule_non_posting`.

## Upstream files

`App.module.ts` (register), `Roles/AbilitySchema.ts` + `i18n/en/ability.json` (`schedule-reports`),
`i18n/en/audit_log.json` (action labels).

## Not in this pass

Web UI; report groups (one email for several reports); notifying the owner by email when a run skips; custom
builder and budget kinds (registry-ready).
