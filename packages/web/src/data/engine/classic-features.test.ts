import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setSession } from '@/lib/auth/session';
import { stubEngine } from '@/test/stub-engine';
import { classicNotice, fillDocument, matchDocumentPath, resetClassicFeatures } from './classic-features';
import { request } from './http';

const D = { branchId: 3, warehouseId: 7 };

describe('matchDocumentPath', () => {
  it('matches document creates and edits, not other writes', () => {
    expect(matchDocumentPath('POST', '/api/sale-invoices')?.rule.warehouse).toBe(true);
    expect(matchDocumentPath('PUT', '/api/bills/{id}')?.editParam).toBe('id');
    expect(matchDocumentPath('POST', '/api/expenses')?.rule.warehouse).toBe(false);
    expect(matchDocumentPath('POST', '/api/credit-notes/{creditNoteId}/refunds')?.editParam).toBeNull();
    expect(matchDocumentPath('POST', '/api/customers')?.rule.target).toBe('contact');
    expect(matchDocumentPath('PUT', '/api/customers/{id}')).toBeNull();
    expect(matchDocumentPath('POST', '/api/sale-receipts/{id}/void')).toBeNull();
    expect(matchDocumentPath('GET', '/api/sale-invoices')).toBeNull();
    expect(matchDocumentPath('POST', '/api/ob/budgets')).toBeNull();
  });
});

describe('fillDocument', () => {
  it('fills branch and warehouse at the top level without overwriting', () => {
    const rule = matchDocumentPath('POST', '/api/bills')!.rule;
    expect(fillDocument({ vendorId: 1 }, rule, D)).toEqual({ vendorId: 1, branchId: 3, warehouseId: 7 });
    expect(fillDocument({ branch_id: 9 }, rule, D)).toEqual({ branch_id: 9, warehouseId: 7 });
    expect(fillDocument({ branchId: 9, warehouseId: 8 }, rule, D)).toEqual({ branchId: 9, warehouseId: 8 });
  });

  it('only fills a warehouse on the document types the warehouse validators check', () => {
    const rule = matchDocumentPath('POST', '/api/expenses')!.rule;
    expect(fillDocument({}, rule, D)).toEqual({ branchId: 3 });
  });

  it('fills a warehouse on a refund receipt (saved as a credit note by the engine)', () => {
    const rule = matchDocumentPath('POST', '/api/ob/refund-receipts')!.rule;
    expect(fillDocument({ customerId: 1 }, rule, D)).toEqual({ customerId: 1, branchId: 3, warehouseId: 7 });
  });

  it('skips a feature that is off', () => {
    const rule = matchDocumentPath('POST', '/api/sale-invoices')!.rule;
    expect(fillDocument({}, rule, { branchId: null, warehouseId: 7 })).toEqual({ warehouseId: 7 });
  });

  it('fills nested payments for receive payment and pay bills', () => {
    const rp = matchDocumentPath('POST', '/api/ob/receive-payment')!.rule;
    expect(fillDocument({ payment: { amount: 1 }, credits: [] }, rp, D)).toEqual({
      payment: { amount: 1, branchId: 3 },
      credits: [],
    });
    expect(fillDocument({ payment: null }, rp, D)).toEqual({ payment: null });
    const pb = matchDocumentPath('POST', '/api/ob/pay-bills')!.rule;
    expect(fillDocument({ payments: [{ a: 1 }, { branchId: 5 }] }, pb, D)).toEqual({
      payments: [{ a: 1, branchId: 3 }, { branchId: 5 }],
    });
  });

  it('gives a new contact an opening-balance branch only when it has an opening balance', () => {
    const rule = matchDocumentPath('POST', '/api/vendors')!.rule;
    expect(fillDocument({ displayName: 'A' }, rule, D)).toEqual({ displayName: 'A' });
    expect(fillDocument({ openingBalance: 10 }, rule, D)).toEqual({
      openingBalance: 10,
      openingBalanceBranchId: 3,
    });
  });
});

describe('request() with classic features', () => {
  beforeEach(() => {
    resetClassicFeatures();
    setSession({ mode: 'api', token: 'tok', organizationId: 'org1', email: 'me@example.test' });
  });
  afterEach(() => {
    setSession(null);
    vi.unstubAllGlobals();
  });

  const engine = (features: { name: string; is_accessible: boolean }[]) =>
    stubEngine((req) => {
      const p = new URL(req.url).pathname;
      if (p === '/api/dashboard/boot') return { body: { abilities: [], features } };
      if (p === '/api/branches')
        return {
          body: [
            { id: 1, primary: false },
            { id: 2, primary: true },
          ],
        };
      if (p === '/api/warehouses') return { body: [{ id: 5, primary: true }] };
      if (p === '/api/sale-invoices/44') return { body: { id: 44, branch_id: 9, warehouse_id: null } };
      return { body: { id: 1 } };
    });

  it('sends bodies unchanged and reads boot once when both features are off', async () => {
    const calls = engine([{ name: 'branches', is_accessible: false }]);
    await request('POST', '/api/sale-invoices', { body: { customerId: 1 } });
    await request('POST', '/api/bills', { body: { vendorId: 1 } });
    await request('POST', '/api/ob/budgets', { body: { name: 'x' } });
    expect(calls.filter((c) => c.path === '/api/dashboard/boot')).toHaveLength(1);
    expect(calls.some((c) => c.path === '/api/branches')).toBe(false);
    expect(calls.find((c) => c.path === '/api/sale-invoices')?.body).toEqual({ customerId: 1 });
  });

  it('fills the primary branch and warehouse on a new document', async () => {
    const calls = engine([
      { name: 'branches', is_accessible: true },
      { name: 'warehouses', is_accessible: true },
    ]);
    await request('POST', '/api/sale-invoices', { body: { customerId: 1 } });
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({
      customerId: 1,
      branchId: 2,
      warehouseId: 5,
    });
  });

  it('keeps the document’s own branch on an edit', async () => {
    const calls = engine([
      { name: 'branches', is_accessible: true },
      { name: 'warehouses', is_accessible: true },
    ]);
    await request('PUT', '/api/sale-invoices/{id}', { path: { id: 44 }, body: { customerId: 1 } });
    expect(calls.find((c) => c.method === 'PUT')?.body).toEqual({
      customerId: 1,
      branchId: 9,
      warehouseId: 5,
    });
  });

  it('treats an unreadable boot as off', async () => {
    const calls = stubEngine((req) =>
      new URL(req.url).pathname === '/api/dashboard/boot' ? { status: 500, body: {} } : { body: { id: 1 } },
    );
    await request('POST', '/api/expenses', { body: { amount: 1 } });
    expect(calls.find((c) => c.method === 'POST')?.body).toEqual({ amount: 1 });
  });
});

describe('classicNotice', () => {
  it('names the features that are on, and nothing when none is', () => {
    expect(classicNotice({ branches: false, warehouses: false })).toBeNull();
    expect(classicNotice({ branches: true, warehouses: false })).toMatch(
      /branches feature on.*primary branch\./,
    );
    expect(classicNotice({ branches: false, warehouses: true })).toMatch(
      /warehouses feature on.*primary warehouse\./,
    );
    expect(classicNotice({ branches: true, warehouses: true })).toMatch(/branches and warehouses/);
  });
});
