/**
 * A parent account's row carries what was posted to the parent itself; the
 * closing "Total" child carries the sum with its sub-accounts.
 */
interface ParentRow {
  rowTypes?: string[];
  children?: ParentRow[];
}

interface CellProps {
  row: { canExpand?: boolean; isExpanded?: boolean; original: ParentRow };
  column: { accessor: (original: ParentRow) => unknown };
  value: unknown;
}

const NAME_ACCESSOR = 'cells[0].value';

const totalRowOf = (row: ParentRow): ParentRow | undefined => {
  const last = row.children?.[row.children.length - 1];
  return last?.rowTypes?.includes('TOTAL') ? last : undefined;
};

/** A collapsed row hides its "Total" child, so it shows that child's amounts. */
function CollapsedTotalCell({ row, column, value }: CellProps) {
  const total =
    row.canExpand && !row.isExpanded ? totalRowOf(row.original) : undefined;

  return <>{total ? column.accessor(total) : value}</>;
}

export const withCollapsedTotals = <
  Column extends { accessor?: unknown; columns?: Column[] },
>(
  columns: Column[],
): Column[] =>
  columns.map((column) => {
    if (column.columns) {
      return { ...column, columns: withCollapsedTotals(column.columns) };
    }
    return column.accessor === NAME_ACCESSOR
      ? column
      : { ...column, Cell: CollapsedTotalCell };
  });

/** Marks the account parents, whose expanded row has an amount of its own. */
export const ownAmountRowClassName = (row: ParentRow): string | undefined =>
  row.rowTypes?.includes('ACCOUNT') && totalRowOf(row)
    ? 'row--own-amount'
    : undefined;
