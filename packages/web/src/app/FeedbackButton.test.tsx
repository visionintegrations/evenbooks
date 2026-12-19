import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { FeedbackButton, feedbackErrorText } from './FeedbackButton';
import { ApiError } from '@/lib/api/errors';

const engine = (enabled: boolean, post?: () => { status?: number; body: unknown }) =>
  stubEngine((req) => {
    const path = new URL(req.url).pathname;
    if (path === '/api/ob/feedback/status') return { body: { enabled } };
    if (path === '/api/ob/feedback' && req.method === 'POST')
      return post?.() ?? { status: 201, body: { received: true } };
    return undefined;
  });

describe('Feedback button', () => {
  beforeEach(() =>
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' }),
  );
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  it('is hidden when the server has it off', async () => {
    const calls = engine(false);
    renderRoute(FeedbackButton, { url: '/' });
    await waitFor(() => expect(calls.some((c) => c.path === '/api/ob/feedback/status')).toBe(true));
    expect(screen.queryByRole('button', { name: 'Send feedback' })).toBeNull();
  });

  it('is hidden with sample data', () => {
    setSession(null);
    const calls = engine(true);
    renderRoute(FeedbackButton);
    expect(screen.queryByRole('button', { name: 'Send feedback' })).toBeNull();
    expect(calls).toHaveLength(0);
  });

  it('sends kind, text, route only and app version, then thanks the user', async () => {
    const calls = engine(true);
    renderRoute(FeedbackButton, { url: '/invoices/42?name=Jane#x', routePath: '/invoices/$id' });
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Send feedback' }));
    expect(screen.getByText(/do not include bank details or passwords/)).toBeTruthy();
    await user.click(screen.getByRole('radio', { name: 'Idea' }));
    await user.type(screen.getByLabelText('Your message'), 'Please add dark mode');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect(await screen.findByText(/Thank you\. Your message was received/)).toBeTruthy();
    const post = calls.find((c) => c.method === 'POST')!;
    expect(post.body).toMatchObject({ kind: 'idea', message: 'Please add dark mode' });
    expect((post.body as { page: string }).page).toBe('/invoices/42');
    expect(typeof (post.body as { appVersion: string }).appVersion).toBe('string');
  });

  it('keeps the typed text and shows a plain error on failure', async () => {
    engine(true, () => ({ status: 500, body: { message: 'secret internals' } }));
    renderRoute(FeedbackButton);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Send feedback' }));
    await user.type(screen.getByLabelText('Your message'), 'It broke');
    await user.click(screen.getByRole('button', { name: 'Send' }));
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toMatch(/did not send/);
    expect(alert.textContent).not.toMatch(/secret internals/);
    expect((screen.getByLabelText('Your message') as HTMLTextAreaElement).value).toBe('It broke');
  });

  it('asks for a little more text before sending anything', async () => {
    const calls = engine(true);
    renderRoute(FeedbackButton);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Send feedback' }));
    await user.click(screen.getByRole('button', { name: 'Send' }));
    expect((await screen.findByRole('alert')).textContent).toMatch(/write a little more/);
    expect(calls.some((c) => c.method === 'POST')).toBe(false);
  });

  it('closes with Escape (keyboard)', async () => {
    engine(true);
    renderRoute(FeedbackButton);
    const user = userEvent.setup();
    await user.click(await screen.findByRole('button', { name: 'Send feedback' }));
    expect(screen.getByRole('dialog')).toBeTruthy();
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  });
});

describe('feedbackErrorText', () => {
  it('shows the server wording for a rate limit and plain text otherwise', () => {
    expect(feedbackErrorText(new ApiError('Try again later.', 429))).toBe('Try again later.');
    expect(feedbackErrorText(new ApiError('boom', 500))).toMatch(/did not send/);
    expect(feedbackErrorText(new Error('x'))).toMatch(/did not send/);
  });
});
