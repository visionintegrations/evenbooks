import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { ApiError } from '@/lib/api/errors';
import { renderRoute } from '@/test/render-route';
import { PublicEstimatePage } from './PublicEstimatePage';

type Call = { method: string; path: string; body?: unknown };
const calls: Call[] = [];
let respond: (call: Call) => unknown;

// A plain async wrapper (not a vi.fn) so a thrown ApiError is just a rejected promise the page handles.
vi.mock('@/data/engine/http', () => ({
  publicRequest: async (method: string, path: string, body?: unknown) => {
    calls.push({ method, path, body });
    return respond({ method, path, body });
  },
}));

const ESTIMATE = {
  companyName: 'Sample Co',
  customerName: 'A Customer',
  estimateNumber: 'EST-7',
  estimateDate: '2026-12-01',
  expirationDate: '2026-12-31',
  message: null,
  currencyCode: 'USD',
  subtotal: 250,
  discountAmount: null,
  adjustment: null,
  total: 250,
  status: 'pending',
  acceptedBy: null,
  canRespond: true,
  lines: [{ index: 1, itemName: 'Consulting', description: null, quantity: 2, rate: 125, amount: 250 }],
};

const renderPage = () =>
  renderRoute(() => <PublicEstimatePage />, { routePath: '/estimate/$token', url: '/estimate/tok123' });

describe('<PublicEstimatePage />', () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it('shows the estimate and accepts it with the typed name', async () => {
    const user = userEvent.setup();
    let accepted = false;
    respond = ({ method }) => {
      if (method === 'POST') {
        accepted = true;
        return {};
      }
      return accepted ? { ...ESTIMATE, status: 'accepted', acceptedBy: 'Pat', canRespond: false } : ESTIMATE;
    };
    renderPage();
    expect(await screen.findByRole('heading', { name: 'Estimate EST-7' })).toBeInTheDocument();
    expect(screen.getAllByText('$250.00').length).toBeGreaterThan(0);
    await user.click(screen.getByRole('button', { name: 'Accept estimate' }));
    expect(screen.getByRole('alert')).toHaveTextContent('Type your name to respond.');
    await user.type(screen.getByLabelText('Your name'), 'Pat');
    await user.click(screen.getByRole('button', { name: 'Accept estimate' }));
    expect(await screen.findByText(/Accepted by Pat\./)).toBeInTheDocument();
    expect(calls).toContainEqual({
      method: 'POST',
      path: '/api/ob/public/estimates/tok123/accept',
      body: { name: 'Pat' },
    });
  });

  it('sends the optional reason when declining', async () => {
    const user = userEvent.setup();
    respond = ({ method }) => (method === 'POST' ? {} : ESTIMATE);
    renderPage();
    await user.click(await screen.findByRole('button', { name: 'Decline' }));
    await user.type(screen.getByLabelText('Your name'), 'Pat');
    await user.type(screen.getByLabelText('Reason (optional)'), 'Too high');
    await user.click(screen.getByRole('button', { name: 'Decline estimate' }));
    await waitFor(() =>
      expect(calls).toContainEqual({
        method: 'POST',
        path: '/api/ob/public/estimates/tok123/decline',
        body: { name: 'Pat', reason: 'Too high' },
      }),
    );
  });

  it.each([
    [404, 'This link is not valid'],
    [410, 'This link has expired'],
    [429, 'Too many attempts'],
  ])('explains a %i on load', async (status, text) => {
    respond = () => {
      throw new ApiError('nope', status);
    };
    renderPage();
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('Estimate unavailable');
    expect(alert).toHaveTextContent(text);
  });

  it('says when a response was already recorded', async () => {
    const user = userEvent.setup();
    respond = ({ method }) => {
      if (method === 'POST') throw new ApiError('conflict', 409, ['ESTIMATE_ALREADY_RESPONDED']);
      return ESTIMATE;
    };
    renderPage();
    await user.type(await screen.findByLabelText('Your name'), 'Pat');
    await user.click(screen.getByRole('button', { name: 'Accept estimate' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('already recorded');
  });

  it('shows a declined estimate without the response form', async () => {
    respond = () => ({ ...ESTIMATE, status: 'rejected', canRespond: false });
    renderPage();
    expect(await screen.findByText(/This estimate was declined\./)).toBeInTheDocument();
    expect(screen.queryByLabelText('Your name')).not.toBeInTheDocument();
  });
});
