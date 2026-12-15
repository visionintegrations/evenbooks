import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { setSession } from '@/lib/auth/session';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { REVALUATION_KEYS, UnrealizedGainLossReportPage } from './GainLossReportPages';

const WAIT = { timeout: 5000 };
const pathOf = (req: Request) => `${req.method} ${new URL(req.url).pathname}`;
const run = (id: number, status: 'posted' | 'voided') => ({
  id,
  date: '2026-11-30',
  reversal_date: '2026-12-01',
  status,
  gain_loss: '22.500',
  rates: [{ currency_code: 'EUR', rate: '1.250000000' }],
  lines: [],
  voided_at: status === 'voided' ? '2026-12-02' : null,
});

describe('Unrealized Gain and Loss: Revalue now and Void (M8-FX slice 4)', () => {
  beforeEach(() => {
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'a@example.com' });
  });
  afterEach(() => vi.unstubAllGlobals());

  it('prefills the stored rate, posts the edited rate as a map, then voids after confirming', async () => {
    let voided = false;
    let posted = false;
    const calls = stubEngine((req) => {
      switch (pathOf(req)) {
        case 'GET /api/ob/fx/settings':
          return { body: { enabled: true, base_currency: 'USD', in_use: true } };
        case 'GET /api/ob/fx/reports/unrealized-gain-loss':
          return {
            body: {
              as_of_date: '2026-11-30',
              currency_code: 'USD',
              rates: [{ currency_code: 'EUR', rate: '1.250000000' }],
              items: [
                {
                  kind: 'invoice',
                  id: 7,
                  number: 'INV-1',
                  currency_code: 'EUR',
                  foreign_open: '150',
                  booked_home: '165',
                  rate: '1.250000000',
                  revalued_home: '187.5',
                  gain_loss: '22.5',
                },
              ],
              not_revalued: [],
              total: '22.5',
              posted: null,
            },
          };
        case 'GET /api/ob/fx/revaluations':
          return { body: { revaluations: posted ? [run(4, voided ? 'voided' : 'posted')] : [] } };
        case 'POST /api/ob/fx/revaluations':
          posted = true;
          return { body: run(4, 'posted') };
        case 'POST /api/ob/fx/revaluations/4/void':
          voided = true;
          return { body: run(4, 'voided') };
        default:
          return undefined;
      }
    });
    const user = userEvent.setup();
    const { client } = renderRoute(() => <UnrealizedGainLossReportPage />);
    const invalidate = vi.spyOn(client, 'invalidateQueries');
    const invalidated = () => invalidate.mock.calls.map(([f]) => JSON.stringify(f?.queryKey));
    const postingKeys = ['fx', 'reports', 'register', 'accounts', 'journals', 'dashboard'].map((k) =>
      JSON.stringify([k]),
    );
    expect(REVALUATION_KEYS.map((k) => JSON.stringify(k))).toEqual(postingKeys);
    expect(await screen.findByTestId('fx-unrealized-rates', {}, WAIT)).toHaveTextContent('1 EUR = 1.25 USD');
    expect(screen.getByTestId('fx-unrealized-total')).toHaveTextContent('$22.50');
    expect(await screen.findByText('No revaluations yet.', {}, WAIT)).toBeInTheDocument();

    await user.click(screen.getByRole('button', { name: 'Revalue now' }));
    const dialog = await screen.findByRole('dialog', { name: 'Revalue foreign balances' });
    const rate = within(dialog).getByLabelText('1 EUR = ? USD');
    expect(rate).toHaveValue('1.25');
    await user.clear(rate);
    await user.type(rate, '1.3');
    await user.click(within(dialog).getByRole('button', { name: 'Post revaluation' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/ob/fx/revaluations');
    expect(post?.body).toEqual({ date: '2026-11-30', rates: { EUR: '1.3' } });
    // Posting refreshes every screen that shows the new journals.
    expect(invalidated()).toEqual(postingKeys);
    invalidate.mockClear();

    await user.click(await screen.findByRole('button', { name: /^Void revaluation of / }, WAIT));
    const confirm = await screen.findByRole('dialog', { name: 'Void this revaluation?' });
    await user.click(within(confirm).getByRole('button', { name: 'Void' }));
    await waitFor(() => expect(voided).toBe(true), WAIT);
    expect(await screen.findByText('Voided', {}, WAIT)).toBeInTheDocument();
    // Voiding refreshes the same screens.
    expect(invalidated()).toEqual(postingKeys);
  }, 20_000);

  it('leaves a removed currency out, and keeps the dialog open with Cancel and Close disabled while posting', async () => {
    let release: (() => void) | null = null;
    const calls = stubEngine((req) => {
      switch (pathOf(req)) {
        case 'GET /api/ob/fx/settings':
          return { body: { enabled: true, base_currency: 'USD', in_use: true } };
        case 'GET /api/ob/fx/reports/unrealized-gain-loss':
          return {
            body: {
              as_of_date: '2026-11-30',
              currency_code: 'USD',
              rates: [
                { currency_code: 'EUR', rate: '1.250000000' },
                { currency_code: 'GBP', rate: '1.270000000' },
              ],
              items: [
                {
                  kind: 'invoice',
                  id: 7,
                  number: 'INV-1',
                  currency_code: 'EUR',
                  foreign_open: '150',
                  booked_home: '165',
                  rate: '1.250000000',
                  revalued_home: '187.5',
                  gain_loss: '22.5',
                },
              ],
              not_revalued: [],
              total: '22.5',
              posted: null,
            },
          };
        case 'GET /api/ob/fx/revaluations':
          return { body: { revaluations: [] } };
        case 'POST /api/ob/fx/revaluations':
          return new Promise((resolve) => {
            release = () => resolve({ body: run(5, 'posted') });
          });
        default:
          return undefined;
      }
    });
    const user = userEvent.setup();
    renderRoute(() => <UnrealizedGainLossReportPage />);
    await user.click(await screen.findByRole('button', { name: 'Revalue now' }, WAIT));
    const dialog = await screen.findByRole('dialog', { name: 'Revalue foreign balances' });
    await user.click(within(dialog).getByRole('button', { name: 'Leave GBP out of this revaluation' }));
    expect(within(dialog).queryByLabelText('1 GBP = ? USD')).toBeNull();
    // The last currency can't be removed.
    expect(within(dialog).queryByRole('button', { name: /^Leave EUR out/ })).toBeNull();
    await user.click(within(dialog).getByRole('button', { name: 'Post revaluation' }));
    await waitFor(() => expect(release).not.toBeNull(), WAIT);
    expect(within(dialog).getByRole('button', { name: 'Cancel' })).toBeDisabled();
    expect(within(dialog).getByRole('button', { name: 'Close' })).toBeDisabled();
    await user.keyboard('{Escape}');
    expect(screen.getByRole('dialog', { name: 'Revalue foreign balances' })).toBeInTheDocument();
    release!();
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull(), WAIT);
    const post = calls.find((c) => c.method === 'POST' && c.path === '/api/ob/fx/revaluations');
    expect(post?.body).toEqual({ date: '2026-11-30', rates: { EUR: '1.25' } });
  }, 20_000);
});
