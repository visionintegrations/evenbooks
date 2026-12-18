# Beta feedback button

Signed-in users get a small "Feedback" button in the top bar. They pick Problem or Idea, type a message and press
Send. The server opens a GitHub issue for it. The browser never talks to GitHub.

## Turn it on

Set both in `.env` (the server container reads `.env` through `env_file`):

| Variable                | Value                                                                                    |
| ----------------------- | ---------------------------------------------------------------------------------------- |
| `FEEDBACK_GITHUB_TOKEN` | A fine-grained personal access token for one repository, with **Issues: Read and write** |
| `FEEDBACK_GITHUB_REPO`  | `owner/name` of the repository that receives the issues                                  |

Create the token with access to that single repository only and no other permission. If either value is empty or
`FEEDBACK_GITHUB_REPO` is not a plain `owner/name`, the feature is off and the button is hidden. Then run
`pnpm cli:system:migrate:latest` (it adds the `ob_feedback` table to the system database).

## What happens

1. The message is stored in `ob_feedback` (system database) first, with the company and user ids kept only there.
2. A queue job sends it to `https://api.github.com/repos/<repo>/issues` (fixed host, 10 second timeout, redirects not
   followed). Failures retry with backoff. A row that has an issue number is never sent again.
3. A sweep every 15 minutes re-queues rows that were never queued or that failed. `FeedbackService.resendUnsent(ids?)`
   is the hook for a later admin "resend" action.

The issue holds: a `problem` or `idea` label, a title from the first line (up to 80 characters, plain text), the
message inside a code fence (so mentions, issue links, HTML and images are not rendered), the page route (query,
hash and record ids removed) and the app version. It does not hold the company name, the user's name or email.

The token and GitHub's replies are never logged, stored or returned. Rows keep only a short code such as
`github_401` in `last_error`.

## Limits

Per user: 5 messages per 10 minutes and 20 per day. All users: 200 per day. A message is 3 to 2000 characters.
Limits are fixed windows kept in Redis; if Redis is down, sending is refused.
