# M8 P3: Send and print (G4, G5)

Owner: Ops. Gaps G4 (email a sales form) and G5 (print or preview a sales form) from `m8-web-parity.md`.

## Problem

In the new web app, "Print or Preview" on the invoice form does nothing and "Save and send" saves and then says
emailing is not available. Estimates have neither action. Statements can be previewed as PDF but not emailed (B3
deferred it). Users must print and check forms, and emailing an invoice is the core send-and-get-paid loop.

## QuickBooks Online behaviour (UX_PARITY_SPEC.md 3.1, 3.2, 3.8)

- Invoice and estimate footers carry **Print or Preview** and a split **Save and send** button (3.1, 3.2, line 302/318).
- Save and send saves the form, then opens an email panel: To (several addresses), Cc/Bcc, Subject, Body, with the
  form's PDF attached. Sending marks the invoice as sent; lists show the sent state.
- Statements (3.8): **Print or Preview** and **Save and send** for the selected customers.

## API used

| Action                     | Endpoint                                                                                                             |
| -------------------------- | -------------------------------------------------------------------------------------------------------------------- |
| PDF (invoice)              | `GET /api/sale-invoices/{id}` with `Accept: application/pdf` (upstream)                                              |
| PDF (estimate)             | `GET /api/sale-estimates/{id}` with `Accept: application/pdf` (upstream)                                             |
| PDF (receipt, payment, CN) | `GET /api/sale-receipts/{id}`, `/payments-received/{id}`, `/credit-notes/{id}` (same header)                         |
| Email defaults             | `GET /api/{sale-invoices,sale-estimates,...}/{id}/mail` (to, subject, message, from options)                         |
| Send                       | `POST /api/{...}/{id}/mail` `{ to[], cc[], subject, message, attachInvoice/attachEstimate/attachReceipt/attachPdf }` |
| Mail configured?           | **new** `GET /api/ob/mail/status` → `{ configured }`                                                                 |
| Sent state                 | **new** `GET /api/ob/sent-mails?docType=invoice&docIds=1,2` → latest send per document                               |
| Email a statement          | **new** `POST /api/ob/customers/{id}/statement/mail`                                                                 |

The data layer covers all five sales forms; the web wires the forms that exist today (invoice, estimate,
statement). Sales receipt, credit memo and refund receipt forms arrive with P4 and reuse the same dialog.

## Server change (new module `modules/ob/SalesMail`, no upstream logic edits)

The engine queues invoice/estimate mail (BullMQ) and the HTTP call returns before the mail goes out, and it keeps no
"sent" record (an invoice's `delivered_at` means "posted", which the web sets on every save). So:

- Table `ob_sent_mails` (doc_type, doc_id, sent_to, subject, sent_at). A subscriber on the engine's five
  `on*MailSent` events writes a row only after the transport accepted the mail. Failed sends write nothing.
- `GET ob/mail/status` reports whether an SMTP host is set (`mail.host`), so the dialog can say so before sending
  instead of the job failing silently in the queue.
- `POST ob/customers/:id/statement/mail` builds the statement (B3 `StatementsService`), renders the PDF
  (`StatementsPdfService`, optional), sends synchronously through `MailTransporter`, and records a `statement` row.
  Errors: `MAIL_NOT_CONFIGURED` (422), `MAIL_RECIPIENT_REQUIRED` (400), transport failure `MAIL_SEND_FAILED` (502).
  Permissions: the B3 statement save rights (view customer, invoice, payment + edit customer).
- Upstream edits: `App.module.ts` registers the module (one line in the git history).

No accounting entries: sending and printing post nothing, so no invariant check is added.

## Web

- `features/send/`: `SendFormDialog` (To, Cc, Subject, Message, Attach PDF), pure `send-logic.ts` (address parsing
  and validation, DTO per form kind), `openPdf()` helper. Engine calls in `data/engine/send.ts`.
- Invoice: Print or Preview opens the saved invoice's PDF in a new tab (a new or edited form asks to be saved
  first: QBO previews unsaved forms, the engine renders only saved ones; known gap);
  Save and send saves, then opens the dialog prefilled from the engine's mail defaults; a "Sent" badge with the
  date shows in the form header and the invoice list Status column.
- Estimate: the same two actions.
- Statement: "Save and send" opens the dialog in per-recipient mode (subject, message, attach PDF; each customer
  gets their own copy at the address on file), saves the statements, then emails each selected customer that has an
  email address. Customers without one are listed and skipped (saved, not sent).
- "Save and send" on a new form: the page remounts on `/…/$id` after the first save, so a one-shot sessionStorage
  marker opens the dialog there (no router change).
- Sample sessions: actions are simulated (toast), as Save and send was before.

## Edge cases

- No SMTP configured: the dialog shows a notice and disables Send; statement mail returns `MAIL_NOT_CONFIGURED`.
- Customer with no email: To is empty; Send stays disabled until a valid address is typed.
- Invalid address: inline error; max 10 addresses per field (client) to stop paste accidents.
- Mail failure after queueing (invoice/estimate): no sent row, so the form still shows "Not sent"; the user can
  send again. The toast says "queued", not "sent", for queued forms.
- PDF service down: the engine returns 5xx/503; the toast says the PDF service is unavailable.
- Popup blocked: the PDF opens through a pre-opened tab; if blocked, a download link toast is shown instead.

## Test plan

- Jest: `SalesMail.service.spec.ts` (record/latest, configured), `StatementMail.service.spec.ts` (no SMTP, no
  recipient, attach PDF, transport failure, records sent row).
- Vitest: `send-logic.test.ts`, `SendFormDialog.test.tsx`, engine wire shape in `send.test.ts`.
- Playwright `e2e/send-print.spec.ts` against a live stack: Save and send opens the dialog prefilled, Send posts
  the engine mail endpoint; Print or Preview fetches a PDF. PDF specs **skip** when the PDF service is absent (the
  engine answers 5xx for the PDF probe). The mailbox assertion (mail arrived, invoice shows Sent) runs only when
  `E2E_MAILPIT_URL` points at a mail catcher the server sends to; otherwise that step is skipped.
- CI needs (for the workflow owner): Gotenberg (from M7e) and a Mailpit service with the server's `MAIL_HOST`
  pointed at it.

## Known issues and follow-ups (updated 2026-12-14)

Fixed on this branch:

- Invoice send spec: polls Mailpit for the message, then reloads until the "Sent" badge shows (up to 60 s), since
  the engine sends from a queue. The page itself refetches the sent list at 4, 10 and 20 s after Send.
- Print check: asserts the engine PDF response's status 200 and `application/pdf` type only (headless Chromium
  downloads the PDF and the page reads it as a blob, so Playwright sees an empty body). `E2E_REQUIRE_PDF=1` still
  fails the spec when the PDF service is missing.
- Statement retry: after a partial failure only the unsent customers stay ticked, so a retry does not email (or
  add `ob_sent_mails` rows for) customers already sent. The batch stops only on `MAIL_NOT_CONFIGURED` or a 502;
  any other error, or an invalid address on file, fails that customer alone. A failed `ob_sent_mails` insert
  after the statement went out is logged, not returned as an error.
- Send dialog: Send stays disabled until the SMTP status has loaded, and when it cannot be read.

Open follow-ups (from the PR review, not done here):

- `sent_at`: make UTC handling explicit end to end.
- Sales receipt `sent_to`: check it is recorded from the engine's mail payload.
- Allow-list: add the note the review asked for.
- Spec skip annotations: the PDF/mail-absent paths annotate instead of skipping; revisit.
