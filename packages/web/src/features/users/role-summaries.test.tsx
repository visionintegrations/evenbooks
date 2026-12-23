import { describe, expect, it } from 'vitest';
import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ToastProvider } from '@/components/ui/toast';
import { membersDs } from '@/data/members/source';
import type { TeamRole } from '@/data/members/types';
import { canWith } from '@/lib/permissions';
import { roleAbilities } from '@/test/predefined-roles';
import { isReadOnlyRole } from './role-grid';
import { InviteUserDialog } from './UserDialogs';
import { roleActions, roleDescription, viewerFrom } from './user-rules';

const role = (id: number, slug: string, name: string) =>
  ({ id, slug, name, description: 'from the server', predefined: true, permissions: [] }) as TeamRole;
const roles = [
  role(2, 'staff', 'Staff'),
  role(4, 'accountant', 'Accountant'),
  role(5, 'read-only', 'Read-only'),
];

describe('Accountant and Read-only roles', () => {
  it('can be chosen when inviting, each with what it allows', async () => {
    const user = userEvent.setup();
    render(
      <QueryClientProvider client={new QueryClient()}>
        <ToastProvider>
          <InviteUserDialog open roles={roles} onClose={() => {}} />
        </ToastProvider>
      </QueryClientProvider>,
    );
    await user.selectOptions(screen.getByLabelText('Role'), 'Accountant');
    expect(screen.getByText(roleDescription(roles[1]!))).toBeTruthy();
    expect(roleDescription(roles[1]!)).toContain('closing date');
    await user.selectOptions(screen.getByLabelText('Role'), 'Read-only');
    expect(screen.getByText('Can look at everything, but can’t change anything.')).toBeTruthy();
  });

  it('are built in: viewed, not edited or deleted', () => {
    const viewer = viewerFrom(() => true, false, [], 1);
    for (const r of roles) {
      expect(isReadOnlyRole(r)).toBe(true);
      expect(roleActions(r, 0, viewer)).toEqual({ open: 'view', delete: null });
    }
  });

  it('cannot manage users', () => {
    for (const slug of ['accountant', 'read-only'] as const)
      expect(canWith(roleAbilities(slug))('all', 'manage')).toBe(false);
  });

  it('are listed in sample data', async () => {
    expect((await membersDs().listRoles()).map((r) => r.slug)).toEqual(
      expect.arrayContaining(['accountant', 'read-only']),
    );
  });
});
