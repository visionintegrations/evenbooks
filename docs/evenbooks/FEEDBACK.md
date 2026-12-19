# Beta feedback button

Signed-in users get a small "Feedback" button in the top bar. They pick Problem or Idea, type a message and press
Send. The server opens a GitHub issue for it. The browser never talks to GitHub.

## Turn it on

Set both in `.env` (the server container reads `.env` through `env_file`):

| Variable                | Value                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| `FEEDBACK_GITHUB_TOKEN` | A fine-grained personal access token for one repository, with **Issues: Read and write** |
| `FEEDBACK_GITHUB_REPO`  | `owner/name` of the repository that receives the issues                                  |

Use a **private** repository: the issues hold what users type, which can include business details. Create the
token with access to that single repository only and no other permission. If either value is empty or
`FEEDBACK_GITHUB_REPO` is not a plain `owner/name`, the feature is off and the button is hidden. Then run
`pnpm cli:system:migrate:latest` (it adds the `ob_feedback` table to the system database).

## What happens

1. The message is stored in `ob_feedback` (system database) first, with the company and user ids kept only there.
2. A queue job sends it to `https://api.github.com/repos/<repo>/issues` (fixed host, 10 second timeout, redirects not
   followed). Failures retry with backoff. A row that has an issue number is never sent again.
3. A sweep every 15 minutes re-queues rows that were never queued or that failed. The operator can
   send one again with the [system admin API](SYSTEM_ADMIN.md#feedback); a row released that way is picked up by the
   sweep even after the automatic tries ended. Queueing waits at most 5 seconds, so Redis being down does not hang the request.
4. Duplicate protection. Each row has a random opaque reference (not a row, user or company id) printed as
   `_Reference: <hex>_` at the end of the issue body. Once GitHub may already have created the issue (a timeout or
   reset after the request went out, a 5xx other than 503, a 201 whose body cannot be read, a failure saving the issue number, a worker
   crash while posting) the row goes to the terminal status `unknown`: the sweep skips it and the queue does not retry
   it. Search the issue tracker for the reference; if there is no issue, resend by id
   (`resendUnsent([id])` moves an `unknown` row back to pending). Refused connections, DNS errors, 503, 429 and 403
   prove nothing was created and are retried. `Retry-After` is honoured (capped at 10 minutes). A worker crash
   before the request leaves the row in `sending`; the sweep reclaims it after 10 minutes. The sweep takes the oldest
   rows first.

Statuses: `pending`, `sending`, `posting`, `sent`, `failed`, `unknown`.

The issue holds: a `problem` or `idea` label, a title from the first line (up to 80 characters, plain text), the
message inside a code fence (so mentions, issue links, HTML and images are not rendered), the page route (query,
hash and record ids removed) and the app version. It does not hold the company name, the user's name or email.

The token and GitHub's replies are never logged, stored or returned. Rows keep only a short code such as
`github_401` in `last_error`.

## Limits

Per user: 5 messages per 10 minutes and 20 per day. All users: 200 per day. A message is 3 to 2000 characters. The system database connection is 3-byte utf8, so characters outside the
Basic Multilingual Plane (emoji) are stored as `\u{1f600}` escapes (backslashes before `u{` doubled) and decoded
before they go to GitHub.
Limits are fixed windows kept in Redis; if Redis is down, sending is refused.
