import { useState } from 'react';
import { act, fireEvent, render, screen, within } from '@testing-library/react';
import type { ColumnDef, RowSelectionState, VisibilityState } from '@tanstack/react-table';
import { describe, expect, it, vi } from 'vitest';
import { DataTable, type DataTableProps } from './data-table';

interface Row {
  id: string;
  date: string;
  name: string;
  status: string;
  amount: number;
}
const DATA: Row[] = [
  { id: '1', date: '2026-01-10', name: 'Alder', status: 'Open', amount: 10_000 },
  { id: '2', date: '2026-02-10', name: 'Birch', status: 'Paid', amount: 25_000 },
  { id: '3', date: '2026-03-10', name: 'Cedar', status: 'Open', amount: 40_000 },
  { id: '4', date: '2026-04-10', name: 'Dogwood', status: 'Paid', amount: 55_000 },
];
const COLUMNS: ColumnDef<Row, unknown>[] = [
  { id: 'date', header: 'Date', accessorFn: (r) => r.date },
  { id: 'name', header: 'Name', accessorFn: (r) => r.name },
  { id: 'status', header: 'Status', accessorFn: (r) => r.status },
  { id: 'amount', header: 'Amount', accessorFn: (r) => r.amount, meta: { align: 'right' } },
  { id: 'action', header: 'Action', enableSorting: false, cell: () => 'Edit' },
];

function Table(props: Partial<DataTableProps<Row>>) {
  return <DataTable ariaLabel="Things" data={DATA} columns={COLUMNS} getRowId={(r) => r.id} {...props} />;
}

const names = () =>
  within(screen.getByRole('table'))
    .getAllByRole('row')
    .slice(2)
    .map((r) => within(r).queryAllByRole('cell')[1]?.textContent)
    .filter(Boolean);
const type = (label: string, value: string) =>
  fireEvent.change(screen.getByLabelText(label), { target: { value } });

describe('DataTable column filters', () => {
  it('gives each data column a labelled control chosen from its data, and none to actions', () => {
    render(<Table />);
    expect(screen.getByLabelText('Filter Name')).toHaveAttribute('type', 'text');
    expect(screen.getByLabelText('Filter Status').tagName).toBe('SELECT');
    expect(screen.getByLabelText('Filter Date from')).toHaveAttribute('type', 'date');
    expect(screen.getByLabelText('Filter Amount to')).toHaveAttribute('inputmode', 'decimal');
    expect(screen.queryByLabelText(/Filter Action/)).toBeNull();
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
  });

  it('combines filters, counts matches and clears them all at once', () => {
    render(<Table />);
    type('Filter Status', 'Paid');
    type('Filter Amount from', '300');
    expect(names()).toEqual(['Dogwood']);
    expect(screen.getByText('1 of 4 rows match')).toBeInTheDocument();
    expect(screen.getByText('1–1 of 1')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(names()).toHaveLength(4);
    expect(screen.getByLabelText('Filter Status')).toHaveValue('');
  });

  it('filters dates by calendar day and text case-insensitively', () => {
    render(<Table />);
    type('Filter Date from', '2026-02-10');
    type('Filter Date to', '2026-03-10');
    expect(names()).toEqual(['Birch', 'Cedar']);
    type('Filter Name', 'CED');
    expect(names()).toEqual(['Cedar']);
  });

  it('shows an empty state when nothing matches', () => {
    render(<Table />);
    type('Filter Name', 'zzz');
    expect(screen.getByText('No rows match the column filters.')).toBeInTheDocument();
    expect(screen.getByText('0 of 4 rows match')).toBeInTheDocument();
  });

  it('keeps working when the page passes fewer rows (its own search or filter)', () => {
    const { rerender } = render(<Table />);
    type('Filter Status', 'Open');
    rerender(<Table data={DATA.slice(1, 3)} />);
    expect(names()).toEqual(['Cedar']);
    expect(screen.getByText('1 of 2 rows match')).toBeInTheDocument();
  });

  it('pages through the matching rows only, from the first page', () => {
    render(<Table pageSize={2} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    type('Filter Status', 'Open');
    expect(screen.getByText('1–2 of 2')).toBeInTheDocument();
    expect(names()).toEqual(['Alder', 'Cedar']);
  });

  it('never keeps a hidden row selected, and says so', () => {
    const onChange = vi.fn();
    function Selecting() {
      const [sel, setSel] = useState<RowSelectionState>({});
      return (
        <Table
          selectable
          rowSelection={sel}
          onRowSelectionChange={(s) => {
            onChange(s);
            setSel(s);
          }}
        />
      );
    }
    render(<Selecting />);
    fireEvent.click(screen.getByLabelText('Select all rows'));
    type('Filter Status', 'Open');
    expect(onChange).toHaveBeenLastCalledWith({ '1': true, '3': true });
    expect(screen.getByText(/2 selected rows are no longer shown/)).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: 'Clear filters' }));
    expect(onChange).toHaveBeenLastCalledWith({ '1': true, '3': true });
  });

  it('selects only matching rows with "select all"', () => {
    const onChange = vi.fn();
    render(<Table selectable rowSelection={{}} onRowSelectionChange={onChange} />);
    type('Filter Status', 'Paid');
    fireEvent.click(screen.getByLabelText('Select all rows'));
    expect(onChange).toHaveBeenLastCalledWith({ '2': true, '4': true });
  });

  it('reports the matching rows so a page can total them', () => {
    const onFiltered = vi.fn();
    render(<Table onFilteredIds={onFiltered} pageSize={1} />);
    expect(onFiltered).toHaveBeenLastCalledWith(null);
    type('Filter Status', 'Open');
    expect(onFiltered).toHaveBeenLastCalledWith(['1', '3']);
  });

  it('drops the filter of a column that gets hidden', () => {
    const visible: VisibilityState = {};
    const { rerender } = render(<Table columnVisibility={visible} />);
    type('Filter Name', 'alder');
    rerender(<Table columnVisibility={{ name: false }} />);
    expect(screen.queryByRole('button', { name: 'Clear filters' })).toBeNull();
    expect(within(screen.getByRole('table')).getAllByRole('row')).toHaveLength(6);
  });

  it('can be opened with a button on a narrow screen', () => {
    render(<Table />);
    const toggle = screen.getByRole('button', { name: 'Filters' });
    expect(toggle).toHaveAttribute('aria-expanded', 'false');
    fireEvent.click(toggle);
    expect(toggle).toHaveAttribute('aria-expanded', 'true');
  });

  it('has no filters on a server-paged list or when the page turns them off', () => {
    const { rerender } = render(<Table serverPage={{ page: 1, pageSize: 4, total: 40, onPage: () => {} }} />);
    expect(screen.queryByLabelText('Filter Name')).toBeNull();
    expect(screen.queryByRole('button', { name: 'Filters' })).toBeNull();
    rerender(<Table columnFilters={false} />);
    expect(screen.queryByLabelText('Filter Name')).toBeNull();
  });
});

describe('DataTable rendering', () => {
  // The header counts renders and throws if they run away: the old loop went round in microtasks, so a
  // test that only waited would never have timed out.
  let renders = 0;
  const COUNTED: ColumnDef<Row, unknown>[] = [
    {
      id: 'name',
      header: () => {
        renders += 1;
        if (renders > 200) throw new Error('DataTable is re-rendering without end');
        return 'Name';
      },
      accessorFn: (r) => r.name,
      meta: { filter: 'text', filterLabel: 'Name' },
    },
  ];
  const settle = () => act(() => new Promise<void>((done) => setTimeout(done, 30)));

  it.each([
    ['a stable list', () => DATA],
    ['a list built while rendering', () => DATA.filter(Boolean)],
  ])('comes to rest after a sort and a filter, with %s', async (_, data) => {
    renders = 0;
    function Inline() {
      return <DataTable ariaLabel="Things" data={data()} columns={COUNTED} getRowId={(r) => r.id} />;
    }
    render(<Inline />);
    await settle();
    fireEvent.click(screen.getByRole('button', { name: 'Name' }));
    await settle();
    type('Filter Name', 'a');
    await settle();
    expect(renders).toBeLessThan(20);
  });

  it('goes back to the first page when sorted or given other rows, not when re-rendered', async () => {
    const page = () => screen.getByRole('navigation', { name: 'Pagination' }).textContent;
    const view = render(<Table data={DATA.filter(Boolean)} pageSize={2} />);
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    view.rerender(<Table data={DATA.filter(Boolean)} pageSize={2} />);
    await settle();
    expect(page()).toContain('3–4 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Name' }));
    expect(page()).toContain('1–2 of 4');
    fireEvent.click(screen.getByRole('button', { name: 'Next' }));
    view.rerender(<Table data={DATA.slice(0, 3)} pageSize={2} />);
    await settle();
    expect(page()).toContain('1–2 of 3');
  });
});

describe('DataTable capped lists, blanks and print', () => {
  const notice = () => screen.queryByRole('status', { name: 'Partial list' });

  it('says that sorting and filters cover only the first rows of a capped list', () => {
    const view = render(<Table caps={[{ loaded: 999, cap: 1000, noun: 'bills' }]} />);
    expect(notice()).toBeNull();
    view.rerender(<Table caps={[{ loaded: 1000, cap: 1000, noun: 'bills' }]} />);
    expect(notice()).toHaveTextContent('Sorting and filters cover only the first 1,000 bills.');
  });

  it('offers a (Blank) choice only when a column has blanks', () => {
    const rows = [...DATA, { ...DATA[0]!, id: '5', name: 'Elm', status: '' }];
    const view = render(<Table />);
    expect(screen.queryByRole('option', { name: '(Blank)' })).toBeNull();
    view.rerender(<Table data={rows} />);
    fireEvent.change(screen.getByLabelText('Filter Status'), {
      target: { value: screen.getByRole<HTMLOptionElement>('option', { name: '(Blank)' }).value },
    });
    expect(names()).toEqual(['Elm']);
  });

  it('names the filters for the printed page', () => {
    render(<Table />);
    type('Filter Status', 'Paid');
    type('Filter Amount from', '300');
    expect(screen.getByText('Filtered by Status is Paid; Amount from 300.')).toBeInTheDocument();
  });
});
