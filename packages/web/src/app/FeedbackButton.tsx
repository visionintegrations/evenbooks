import { useAppName } from '@/lib/app-name';
/**
 * Beta "Feedback" button: a small dialog (Problem or Idea, one text box, Send, thank-you). The server turns it into
 * a GitHub issue. Hidden when the server has the feature off, and in sample-data mode (no server to send to).
 */
import { useId, useState } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { MessageSquarePlus } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { Label, Textarea } from '@/components/ui/input';
import { FormAlert } from '@/components/ui/query-state';
import { feedbackEnabled, sendFeedback, type FeedbackKind } from '@/data/feedback';
import { isSampleData } from '@/data/source';
import { ApiError } from '@/lib/api/errors';
import { useInFlight } from '@/lib/use-in-flight';

const MAX = 2000;

/** True when the server has feedback on (never in sample-data mode). Shared by the button and the phone menu entry. */
export function useFeedbackAvailable(): boolean {
  const sample = isSampleData();
  const status = useQuery({
    queryKey: ['feedback', 'status'],
    queryFn: feedbackEnabled,
    enabled: !sample,
    staleTime: Infinity,
    retry: false,
  });
  return !sample && status.data === true;
}

export function FeedbackButton() {
  const available = useFeedbackAvailable();
  const [open, setOpen] = useState(false);
  if (!available) return null;
  return (
    <>
      <button
        type="button"
        onClick={() => setOpen(true)}
        title="Send feedback"
        aria-label="Send feedback"
        className="inline-flex size-9 items-center justify-center gap-1.5 rounded-full text-sm text-muted hover:bg-surface-hover hover:text-fg sm:w-auto sm:px-3"
      >
        <MessageSquarePlus className="size-5" aria-hidden />
        <span className="hidden sm:inline">Feedback</span>
      </button>
      <FeedbackDialog open={open} onClose={() => setOpen(false)} />
    </>
  );
}

/** The wording for a refused send: the server's own text for "too many", plain text otherwise. */
export function feedbackErrorText(err: unknown): string {
  if (err instanceof ApiError && err.status === 429 && err.message) return err.message;
  return 'Sorry, that did not send. Your text is still here. Please try again.';
}

export function FeedbackDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
  const appName = useAppName();
  const id = useId();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const [kind, setKind] = useState<FeedbackKind>('problem');
  const [text, setText] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const inFlight = useInFlight();

  const close = () => {
    onClose();
    // Start fresh next time, but only after a send; an unsent draft is kept.
    if (done) {
      setDone(false);
      setText('');
      setKind('problem');
    }
    setError(null);
  };

  const submit = inFlight(async () => {
    if (text.trim().length < 3) {
      setError('Please write a little more.');
      return;
    }
    setError(null);
    setBusy(true);
    try {
      await sendFeedback({ kind, message: text.trim(), page: pathname });
      setDone(true);
    } catch (err) {
      setError(feedbackErrorText(err));
    } finally {
      setBusy(false);
    }
  });

  return (
    <Dialog open={open} onOpenChange={(o) => (!o ? close() : undefined)}>
      <DialogContent
        title={done ? 'Thank you' : 'Send feedback'}
        description={
          done
            ? undefined
            : `${appName} is in beta. Tell us what went wrong or what you would like. Your message goes to the ${appName} team's issue tracker.`
        }
        className="w-[min(480px,94vw)]"
        closeDisabled={busy}
      >
        {done ? (
          <div>
            <p className="text-sm" role="status">
              Thank you. Your message was received and the team will read it.
            </p>
            <div className="mt-5 flex justify-end">
              <Button readOnlyOk variant="primary" onClick={close}>
                Close
              </Button>
            </div>
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
          >
            <fieldset className="flex gap-4">
              <legend className="mb-1 text-sm font-medium">What is this?</legend>
              {(
                [
                  ['problem', 'Problem'],
                  ['idea', 'Idea'],
                ] as const
              ).map(([value, label]) => (
                <label key={value} className="flex items-center gap-1.5 text-sm">
                  <input
                    type="radio"
                    name={`${id}-kind`}
                    value={value}
                    checked={kind === value}
                    onChange={() => setKind(value)}
                  />
                  {label}
                </label>
              ))}
            </fieldset>
            <div className="mt-3">
              <Label htmlFor={`${id}-text`}>Your message</Label>
              <Textarea
                id={`${id}-text`}
                rows={6}
                maxLength={MAX}
                value={text}
                onChange={(e) => setText(e.target.value)}
                aria-describedby={`${id}-note`}
                autoFocus
              />
            </div>
            <p id={`${id}-note`} className="mt-2 text-xs text-muted">
              We send your message, the page you are on and the app version. Please do not include bank
              details or passwords.
            </p>
            <div className="mt-3">
              <FormAlert>{error}</FormAlert>
            </div>
            <div className="mt-4 flex justify-end gap-2">
              <Button type="button" onClick={close} disabled={busy}>
                Cancel
              </Button>
              <Button readOnlyOk type="submit" variant="primary" disabled={busy}>
                {busy ? 'Sending…' : 'Send'}
              </Button>
            </div>
          </form>
        )}
      </DialogContent>
    </Dialog>
  );
}
