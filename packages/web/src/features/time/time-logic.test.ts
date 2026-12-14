import { describe, expect, it } from 'vitest';
import {
  billableAmountCents,
  billableHoursCenti,
  customerProjectOptions,
  decodeCustomerProject,
  encodeCustomerProject,
  formatDuration,
  formatHoursCenti,
  laborCostCents,
  minutesFromClock,
  parseDuration,
  projectAbilities,
} from './time-logic';

describe('parseDuration', () => {
  it.each([
    ['7:30', 450],
    ['0:05', 5],
    ['7.5', 450],
    ['7', 420],
    ['.25', 15],
    ['1.333', 80],
    ['7h 30m', 450],
    ['7h30m', 450],
    ['45m', 45],
    ['2h', 120],
    ['1.5h', 90],
    ['', 0],
    ['  ', 0],
  ])('%s → %s minutes', (text, minutes) => {
    expect(parseDuration(text)).toBe(minutes);
  });

  it.each(['abc', '7:75', '-1', '1:2:3', '7,5'])('rejects %s', (text) => {
    expect(parseDuration(text)).toBeNull();
  });

  it('formats minutes as h:mm', () => {
    expect(formatDuration(450)).toBe('7:30');
    expect(formatDuration(5)).toBe('0:05');
    expect(formatDuration(1440)).toBe('24:00');
  });
});

describe('start and end times', () => {
  it('subtracts the break', () => {
    expect(minutesFromClock('08:00', '16:30', '0:30')).toBe(480);
    expect(minutesFromClock('8:00', '9:15', '')).toBe(75);
    expect(minutesFromClock('09:00', '17:00', '30m')).toBe(450);
  });
  it('refuses end before start, bad clocks and a break longer than the day', () => {
    expect(minutesFromClock('17:00', '09:00', '')).toBeNull();
    expect(minutesFromClock('25:00', '26:00', '')).toBeNull();
    expect(minutesFromClock('09:00', '10:00', '1:00')).toBeNull();
    expect(minutesFromClock('09:00', '10:00', 'x')).toBeNull();
  });
});

describe('money rules (engine parity)', () => {
  it('20 minutes at 100.00 is 0.33 h and 33.00', () => {
    expect(billableHoursCenti(20)).toBe(33);
    expect(billableAmountCents(20, 10000)).toBe(3300);
  });
  it('7:30 at 80.00 is 600.00; labor at 30.00 is 225.00 (worked example)', () => {
    expect(billableAmountCents(450, 8000)).toBe(60000);
    expect(laborCostCents(450, 3000)).toBe(22500);
  });
  it('rounds half up on integers', () => {
    // 10 min = 0.1666… h → 0.17 h; × 33.33 = 5.6661 → 5.67
    expect(billableHoursCenti(10)).toBe(17);
    expect(billableAmountCents(10, 3333)).toBe(567);
    // 1 min × 0.30 / 60 = 0.005 → 0.01
    expect(laborCostCents(1, 30)).toBe(1);
    expect(formatHoursCenti(750)).toBe('7.50');
    expect(formatHoursCenti(33)).toBe('0.33');
  });
});

describe('Customer/Project', () => {
  const customers = [
    { id: '1', displayName: 'Maple Street Bakery', active: true },
    { id: '2', displayName: 'Old Mill Cafe', active: false },
    { id: '3', displayName: 'Harbor Dental', active: true },
  ];
  const projects = [
    { id: '10', name: 'Kitchen refit', customerId: '1', status: 'in_progress' as const },
    { id: '11', name: 'Signage', customerId: '1', status: 'canceled' as const },
    { id: '12', name: 'Patio', customerId: '2', status: 'in_progress' as const },
  ];

  it('lists active customers with their open projects under them', () => {
    expect(customerProjectOptions(customers, projects).map((o) => o.value)).toEqual(['c:1', 'p:10', 'c:3']);
    expect(customerProjectOptions(customers, projects)[1]).toMatchObject({
      label: 'Maple Street Bakery : Kitchen refit',
      sub: 'Project',
    });
  });
  it('keeps a canceled project the entry already has', () => {
    expect(customerProjectOptions(customers, projects, '11').map((o) => o.value)).toContain('p:11');
  });
  it('encodes and decodes', () => {
    expect(encodeCustomerProject('1', '10')).toBe('p:10');
    expect(encodeCustomerProject('1', null)).toBe('c:1');
    expect(encodeCustomerProject(null, null)).toBe('');
    expect(decodeCustomerProject('p:10', projects)).toEqual({ customerId: '1', projectId: '10' });
    expect(decodeCustomerProject('c:3', projects)).toEqual({ customerId: '3', projectId: null });
    expect(decodeCustomerProject('', projects)).toEqual({ customerId: null, projectId: null });
  });
});

describe('projectAbilities', () => {
  it('maps the engine subjects', () => {
    const role = new Set(['Project:View', 'TimeActivity:View', 'TimeActivity:Create']);
    const a = projectAbilities((s, x) => role.has(`${s}:${x}`));
    expect(a).toMatchObject({
      view: true,
      create: false,
      viewCosts: false,
      viewTransactions: false,
      timeView: true,
      timeCreate: true,
      timeDelete: false,
      manageEmployees: false,
    });
  });
  it('needs the general ledger report for project transactions', () => {
    const role = new Set(['Project:View', 'Report:read-general-ledger', 'Project:view-costs']);
    const a = projectAbilities((s, x) => role.has(`${s}:${x}`));
    expect(a.viewTransactions).toBe(true);
    expect(a.viewCosts).toBe(true);
  });
});
