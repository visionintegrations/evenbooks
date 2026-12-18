import { afterEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import type { TeamRole } from '@/data/members/types';
import { InviteUserDialog } from './UserDialogs';

const roles = [{ id: 2, name: 'Staff', slug: 'staff', description: '' }] as unknown as TeamRole[];

describe('Invite a user: unsaved edits', () => {
  afterEach(() => vi.restoreAllMocks());

  it('asks before Escape discards a typed email, not when empty', async () => {
    const user = userEvent.setup();
    const confirm = vi.spyOn(window, 'confirm').mockReturnValue(false);
    const onClose = vi.fn();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <InviteUserDialog open roles={roles} onClose={onClose} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(confirm).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledTimes(1);
    await user.type(screen.getByLabelText('Email'), 'a@example.test');
    await user.keyboard('{Escape}');
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(1);
    // The Cancel button is an explicit discard and does not ask again.
    await user.click(screen.getByRole('button', { name: 'Cancel' }));
    expect(confirm).toHaveBeenCalledTimes(1);
    expect(onClose).toHaveBeenCalledTimes(2);
  });
});
