import { describe, expect, it } from 'vitest';
import type { Timesheet } from '@/data/types';
import {
  blankRow,
  cellMinutes,
  dayTotals,
  fromTimesheet,
  gridError,
  rowMinutes,
  toTimesheetInput,
  weekTotal,
  type GridRow,
} from './timesheet-grid';

const WEEK = [
  '2026-12-13',
  '2026-12-14',
  '2026-12-15',
  '2026-12-16',
  '2026-12-17',
  '2026-12-18',
  '2026-12-19',
];
const projects = [{ id: '10', customerId: '1' }];

const row = (texts: string[], patch: Partial<GridRow> = {}): GridRow => {
  const r = blankRow();
  texts.forEach((t, i) => (r.cells[i]!.text = t));
  return { ...r, ...patch };
};

describe('timesheet grid totals', () => {
  it('sums rows, days and the week from mixed formats', () => {
    const rows = [row(['', '7:30', '8', '', '', '', '']), row(['', '0:30', '1.25', '', '', '', '2h'])];
    expect(rowMinutes(rows[0]!)).toBe(930);
    expect(rowMinutes(rows[1]!)).toBe(225);
    expect(dayTotals(rows)).toEqual([0, 480, 555, 0, 0, 0, 120]);
    expect(weekTotal(rows)).toBe(1155);
  });
  it('ignores unreadable cells in totals but reports them', () => {
    const rows = [row(['x', '1', '', '', '', '', ''])];
    expect(weekTotal(rows)).toBe(60);
    expect(gridError(rows)).toMatch(/^Row 1: enter time/);
  });
  it('caps a cell and a day at 24 hours', () => {
    expect(cellMinutes('24:00')).toBe(1440);
    expect(cellMinutes('24:01')).toBeNull();
    expect(cellMinutes('24')).toBe(1440);
    expect(cellMinutes('25')).toBeNull();
    expect(gridError([row(['', '20', '', '', '', '', '']), row(['', '5', '', '', '', '', ''])])).toBe(
      'A day can’t have more than 24 hours.',
    );
  });
  it('needs a rate on billable rows and some time', () => {
    expect(gridError([row(['1', '', '', '', '', '', ''], { billable: true })])).toBe(
      'Row 1: enter a rate for billable time.',
    );
    expect(gridError([blankRow()])).toBe('Enter time in at least one day.');
    expect(gridError([row(['1', '', '', '', '', '', ''], { billable: true, rate: '80' })])).toBeNull();
  });
});

describe('timesheet load and save', () => {
  const ts: Timesheet = {
    workerType: 'employee',
    workerId: '5',
    weekDates: WEEK,
    rows: [
      {
        customerId: '1',
        projectId: '10',
        itemId: '3',
        billable: true,
        billRate: 8000,
        description: 'Cabinets',
        cells: [
          { id: '100', date: '2026-12-14', minutes: 450, status: 'unbilled' },
          { id: '101', date: '2026-12-15', minutes: 60, status: 'billed' },
        ],
      },
    ],
  };

  it('loads rows with cell ids, h:mm text and billed cells locked, plus a blank row', () => {
    const rows = fromTimesheet(ts);
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ customerProject: 'p:10', itemId: '3', rate: '80.00', billable: true });
    expect(rows[0]!.cells[1]).toEqual({ id: '100', text: '7:30', locked: false });
    expect(rows[0]!.cells[2]).toEqual({ id: '101', text: '1:00', locked: true });
    expect(rows[1]!.cells.every((c) => c.id === null && c.text === '')).toBe(true);
  });

  it('sends saved cells with their ids, a cleared cell as 0 and new cells without an id', () => {
    const rows = fromTimesheet(ts);
    rows[0]!.cells[1]!.text = ''; // clear a saved cell
    rows[0]!.cells[3]!.text = '2.5'; // new cell in a saved row
    rows[1] = { ...rows[1]!, customerProject: 'c:1', description: ' Site visit ' };
    rows[1]!.cells[0]!.text = '1:15';
    const input = toTimesheetInput(rows, WEEK, { workerType: 'employee', workerId: '5' }, projects);
    expect(input.weekOf).toBe('2026-12-13');
    expect(input.rows).toEqual([
      {
        customerId: '1',
        projectId: '10',
        itemId: '3',
        billable: true,
        billRate: 8000,
        description: 'Cabinets',
        cells: [
          { id: '100', date: '2026-12-14', minutes: 0 },
          { id: '101', date: '2026-12-15', minutes: 60 },
          { id: null, date: '2026-12-16', minutes: 150 },
        ],
      },
      {
        customerId: '1',
        projectId: null,
        itemId: null,
        billable: false,
        billRate: null,
        description: 'Site visit',
        cells: [{ id: null, date: '2026-12-13', minutes: 75 }],
      },
    ]);
  });

  it('leaves out rows with no time and no saved cells', () => {
    const input = toTimesheetInput([blankRow()], WEEK, { workerType: 'vendor', workerId: '9' }, projects);
    expect(input.rows).toEqual([]);
  });
});
