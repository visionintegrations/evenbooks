import { afterEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { SecurityPage } from './SecurityPage';

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

describe('Sign-in & security: new recovery codes', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    setSession(null);
  });

  it('shows the new codes right after re-auth and forgets them once the dialog closes', async () => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org', email: 'a@example.com' });
    let batch = 0;
    const bodies: unknown[] = [];
    vi.stubGlobal(
      'fetch',
      vi.fn(async (req: Request) => {
        const path = new URL(req.url).pathname;
        if (path === '/api/auth/two-factor') return json({ enabled: true, recovery_codes_remaining: 2 });
        if (path === '/api/auth/two-factor/webauthn') return json({ credentials: [] });
        expect(path).toBe('/api/auth/two-factor/recovery-codes');
        bodies.push(await req.json());
        batch += 1;
        return json({ recovery_codes: [`new${batch}-aaaa-bbbb-cccc`, `new${batch}-dddd-eeee-ffff`] });
      }),
    );
    const user = userEvent.setup();
    renderRoute(SecurityPage);

    await user.click(await screen.findByRole('button', { name: 'Make new recovery codes' }));
    let dialog = await screen.findByRole('dialog');
    await user.type(within(dialog).getByLabelText('Your password'), 'pw');
    await user.type(within(dialog).getByLabelText('Code from your authenticator app'), '123456');
    await user.click(within(dialog).getByRole('button', { name: 'Make new codes' }));

    // Shown straight away, in a dialog that stays open.
    const list = await screen.findByRole('list', { name: 'Recovery codes' });
    expect(list).toHaveTextContent('new1-aaaa-bbbb-cccc');
    expect(bodies).toEqual([{ password: 'pw', code: '123456' }]);
    dialog = screen.getByRole('dialog');
    expect(dialog).toHaveTextContent('Your new recovery codes');

    // Escape does not close it before the codes are saved.
    await user.keyboard('{Escape}');
    expect(screen.getByRole('list', { name: 'Recovery codes' })).toBeInTheDocument();

    await user.click(screen.getByRole('checkbox', { name: /I saved my recovery codes/ }));
    await user.click(screen.getByRole('button', { name: 'Done' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());

    // Opening it again asks for re-auth; the old codes are gone.
    await user.click(screen.getByRole('button', { name: 'Make new recovery codes' }));
    dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByLabelText('Your password')).toBeInTheDocument();
    expect(screen.queryByText('new1-aaaa-bbbb-cccc')).not.toBeInTheDocument();
    expect(screen.queryByRole('list', { name: 'Recovery codes' })).not.toBeInTheDocument();
    // Many user-event steps: allow more than the 5s default on a loaded CI runner.
  }, 20000);
});
