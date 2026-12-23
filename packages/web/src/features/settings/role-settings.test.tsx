import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { screen, waitFor } from '@testing-library/react';
import { resetAbilities } from '@/data/engine/abilities';
import { setSession } from '@/lib/auth/session';
import { canWith, settingsAccess } from '@/lib/permissions';
import { mileageAbilities } from '@/features/mileage/mileage-logic';
import { styleAbilities } from '@/features/form-styles/form-style-logic';
import { roleAbilities } from '@/test/predefined-roles';
import { renderRoute } from '@/test/render-route';
import { stubEngine } from '@/test/stub-engine';
import { AccountingSettingsPage } from './AccountingSettingsSection';

const engine = (slug: 'accountant' | 'read-only') =>
  stubEngine((req) => {
    const p = new URL(req.url).pathname;
    if (p === '/api/dashboard/boot') return { body: { abilities: roleAbilities(slug) } };
    if (p === '/api/ob/fiscal-year') {
      const year = { from: '2026-01-01', to: '2026-12-31' };
      return { body: { data: { start_month: 1, this_fiscal_year: year, last_fiscal_year: year } } };
    }
    if (p === '/api/closing-date')
      return { body: { data: { closing_date: '2025-12-31', mode: 'warn', has_password: false } } };
    return undefined;
  });

describe('Settings permissions of the built-in roles', () => {
  it('splits company, closing date and accounting settings', () => {
    const accountant = canWith(roleAbilities('accountant'));
    expect(settingsAccess(accountant)).toEqual({ company: false, closingDate: true, accounting: true });
    expect(mileageAbilities(accountant).editSettings).toBe(true);
    expect(styleAbilities(accountant).edit).toBe(true);
    const reader = canWith(roleAbilities('read-only'));
    expect(settingsAccess(reader)).toEqual({ company: false, closingDate: false, accounting: false });
    expect(styleAbilities(reader).edit).toBe(false);
  });
});

describe('Closing date page', () => {
  beforeEach(() => {
    resetAbilities();
    setSession({ mode: 'api', token: 't', organizationId: 'org', email: 'a@example.test' } as never);
  });
  afterEach(() => vi.unstubAllGlobals());

  it('lets an accountant change the closing date and fiscal year', async () => {
    engine('accountant');
    renderRoute(() => <AccountingSettingsPage />);
    expect(await screen.findByRole('button', { name: 'Edit Close the books' })).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Edit First month of fiscal year' })).toBeTruthy();
  });

  it('shows a read-only member the values with nothing to edit', async () => {
    const calls = engine('read-only');
    renderRoute(() => <AccountingSettingsPage />);
    expect(await screen.findByText(/Closed through/)).toBeTruthy();
    await waitFor(() => expect(calls.some((c) => c.path === '/api/dashboard/boot')).toBe(true));
    expect(screen.queryByRole('button', { name: /^Edit / })).toBeNull();
  });
});
