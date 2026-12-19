export const OB_FEEDBACK_QUEUE = 'ob-feedback';
export const OB_FEEDBACK_SEND_JOB = 'send';
export const OB_FEEDBACK_SWEEP_JOB = 'sweep';
export const OB_FEEDBACK_ATTEMPTS = 5;

export const FEEDBACK_KINDS = ['problem', 'idea'] as const;
export type FeedbackKind = (typeof FEEDBACK_KINDS)[number];

/**
 * pending -> sending (claimed) -> posting (request may be on the wire) ->
 * sent. `unknown` is terminal for the sweep: GitHub may have created the issue,
 * so only a person resends it, by id.
 */
export type FeedbackStatus =
  | 'pending'
  | 'sending'
  | 'posting'
  | 'sent'
  | 'failed'
  | 'unknown';

/** Server-side limits on every field. */
export const FEEDBACK_LIMITS = {
  messageMin: 3,
  messageMax: 2000,
  pageMax: 200,
  versionMax: 40,
  titleMax: 80,
} as const;

/** Per-user and global send limits (fixed windows). */
export const FEEDBACK_RATE = {
  userPerWindow: 5,
  userWindowSeconds: 10 * 60,
  userPerDay: 20,
  globalPerDay: 200,
  daySeconds: 24 * 60 * 60,
} as const;

export const FEEDBACK_MESSAGES = {
  limited:
    'You have sent a lot of feedback in a short time. Please try again later.',
  busy: 'Feedback is very busy today. Please try again tomorrow.',
  unavailable: 'Feedback is not available right now.',
  tooShort: 'Please write a little more.',
} as const;

export const OB_FEEDBACK_BACKOFF_BASE_MS = 30_000;
