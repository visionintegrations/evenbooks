import { describe, expect, it } from 'vitest';
import { approvalChip, historyLabel, needsApproval, primaryLabel, thresholdError } from './model';

const on = { enabled: true, threshold: '1000.00', allowSelfApproval: false };

describe('bill approvals model', () => {
  it('maps the latest status to a chip', () => {
    expect(approvalChip('pending')).toEqual({ label: 'Pending approval', tone: 'warning' });
    expect(approvalChip('approved')?.label).toBe('Approved');
    expect(approvalChip('rejected')?.tone).toBe('danger');
    expect(approvalChip('withdrawn')).toBeNull();
    expect(approvalChip(null)).toBeNull();
    expect(historyLabel('bypassed')).toBe('Posted without approval');
  });

  it('needs approval at or over the threshold, for unposted bills only', () => {
    expect(needsApproval(on, 100_000, false)).toBe(true);
    expect(needsApproval(on, 99_999, false)).toBe(false);
    expect(needsApproval(on, 500_000, true)).toBe(false);
    expect(needsApproval({ ...on, enabled: false }, 500_000, false)).toBe(false);
    expect(needsApproval(undefined, 500_000, false)).toBe(false);
  });

  it('labels the primary button', () => {
    expect(primaryLabel(true, false)).toBe('Save and submit for approval');
    expect(primaryLabel(false, false)).toBe('Save and close');
    expect(primaryLabel(true, true)).toBe('Saving…');
  });

  it('validates the threshold', () => {
    expect(thresholdError('1000')).toBeNull();
    expect(thresholdError('1000.5')).toBeNull();
    expect(thresholdError('-5')).not.toBeNull();
    expect(thresholdError('1.234')).not.toBeNull();
  });
});
