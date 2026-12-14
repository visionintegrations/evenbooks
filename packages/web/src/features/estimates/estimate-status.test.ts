import { describe, expect, it } from 'vitest';
import { canInvoice, canShareLink, estimateStatus, statusChoices } from './estimate-status';

describe('estimateStatus', () => {
  const today = '2026-12-13';
  it('labels each engine status', () => {
    expect(estimateStatus({ status: 'pending', partiallyInvoiced: false }, today).label).toBe('Pending');
    expect(estimateStatus({ status: 'accepted', partiallyInvoiced: false }, today).label).toBe('Accepted');
    expect(estimateStatus({ status: 'rejected', partiallyInvoiced: false }, today).label).toBe('Rejected');
    expect(estimateStatus({ status: 'closed', partiallyInvoiced: false }, today).label).toBe('Closed');
    expect(estimateStatus({ status: 'converted', partiallyInvoiced: false }, today).label).toBe('Converted');
  });
  it('shows partially invoiced before accepted, and expired only for pending ones', () => {
    expect(estimateStatus({ status: 'accepted', partiallyInvoiced: true }, today).label).toBe(
      'Partially invoiced',
    );
    expect(
      estimateStatus({ status: 'pending', partiallyInvoiced: false, expirationDate: '2026-12-01' }, today)
        .label,
    ).toBe('Expired');
    expect(
      estimateStatus({ status: 'accepted', partiallyInvoiced: false, expirationDate: '2026-12-01' }, today)
        .label,
    ).toBe('Accepted');
  });
});

describe('statusChoices', () => {
  it('never offers Converted and leaves out the current status', () => {
    expect(statusChoices('pending').map((c) => c.value)).toEqual(['accepted', 'rejected', 'closed']);
    expect(statusChoices('accepted').map((c) => c.value)).not.toContain('converted');
    expect(statusChoices('converted')).toEqual([]);
  });
});

describe('canInvoice / canShareLink', () => {
  it('allows invoicing open estimates only', () => {
    expect(canInvoice('pending')).toBe(true);
    expect(canInvoice('accepted')).toBe(true);
    expect(canInvoice('converted')).toBe(false);
    expect(canInvoice('closed')).toBe(false);
    expect(canInvoice('rejected')).toBe(false);
  });
  it('shares links until the estimate is closed or converted', () => {
    expect(canShareLink('rejected')).toBe(true);
    expect(canShareLink('closed')).toBe(false);
    expect(canShareLink('converted')).toBe(false);
  });
});
