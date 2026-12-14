import { beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import type * as SessionModule from '@/lib/auth/session';
import type * as Permissions from '@/lib/permissions';
import { renderRoute } from '@/test/render-route';
import { ScheduleFormLoader } from './ScheduleFormPage';
import { reportSchedulesSample, resetReportSchedulesSample } from './mocks';

const session = vi.hoisted(() => ({ current: null as null | { mode: 'api' | 'demo'; userId?: number } }));

vi.mock('@/lib/auth/session', async (importOriginal) => ({
  ...(await importOriginal<typeof SessionModule>()),
  useSession: () => session.current,
}));

// A role that may schedule report emails.
vi.mock('@/lib/permissions', async (importOriginal) => ({
  ...(await importOriginal<typeof Permissions>()),
  useCan: () => (subject: string, action: string) => subject === 'Report' && action === 'schedule-reports',
}));

const renderEdit = () =>
  renderRoute(() => <ScheduleFormLoader id={1} search={{}} />, { routePath: '/reports/schedules/1' });

describe('<ScheduleFormLoader /> edit', () => {
  beforeEach(() => {
    resetReportSchedulesSample();
    session.current = null;
  });

  it('saves an address that was typed in To but not added', async () => {
    const user = userEvent.setup();
    const { router } = renderEdit();
    await user.type(await screen.findByLabelText('To'), 'jordan.blake@example.com');
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/reports/schedules'));
    expect((await reportSchedulesSample.get(1)).to).toContain('jordan.blake@example.com');
  });

  it('blocks the save and shows the inline error when the typed address is refused', async () => {
    const user = userEvent.setup();
    const { router } = renderEdit();
    await user.type(await screen.findByLabelText('Cc'), 'stranger@nowhere.example');
    await user.click(screen.getByRole('button', { name: 'Save schedule' }));
    expect(await screen.findByRole('alert')).toHaveTextContent('stranger@nowhere.example can’t receive');
    expect(router.state.location.pathname).toBe('/reports/schedules/1');
    expect((await reportSchedulesSample.get(1)).cc).toEqual([]);
  });

  it('tells a non-owner that saving makes them the owner', async () => {
    session.current = { mode: 'api', userId: 42 };
    renderEdit();
    expect(await screen.findByRole('note')).toHaveTextContent('you become its owner');
  });

  it('shows no ownership notice to the owner', async () => {
    session.current = { mode: 'demo' };
    renderEdit();
    await screen.findByLabelText('To');
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});
