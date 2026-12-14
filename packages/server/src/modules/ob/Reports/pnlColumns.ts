import { Milli, ZERO, milliToNumber, normalAmount } from './money';
import {
  AccountInfo,
  DrillBase,
  LedgerRow,
  ReportColumn,
  ReportRow,
  drillBase,
} from './report.types';

/** P&L layout in QuickBooks order; mirrors the engine's ProfitLossSchema. */
export const PNL_SECTIONS: Array<
  | { id: string; label: string; types: string[] }
  | { id: string; label: string; equation: Array<[1 | -1, string]> }
> = [
  { id: 'INCOME', label: 'Income', types: ['income'] },
  {
    id: 'COST_OF_SALES',
    label: 'Cost of Goods Sold',
    types: ['cost-of-goods-sold'],
  },
  {
    id: 'GROSS_PROFIT',
    label: 'Gross Profit',
    equation: [
      [1, 'INCOME'],
      [-1, 'COST_OF_SALES'],
    ],
  },
  { id: 'EXPENSES', label: 'Expenses', types: ['expense'] },
  {
    id: 'NET_OPERATING_INCOME',
    label: 'Net Operating Income',
    equation: [
      [1, 'GROSS_PROFIT'],
      [-1, 'EXPENSES'],
    ],
  },
  { id: 'OTHER_INCOME', label: 'Other Income', types: ['other-income'] },
  { id: 'OTHER_EXPENSES', label: 'Other Expenses', types: ['other-expense'] },
  {
    id: 'NET_OTHER_INCOME',
    label: 'Net Other Income',
    equation: [
      [1, 'OTHER_INCOME'],
      [-1, 'OTHER_EXPENSES'],
    ],
  },
  {
    id: 'NET_INCOME',
    label: 'Net Income',
    equation: [
      [1, 'NET_OPERATING_INCOME'],
      [1, 'NET_OTHER_INCOME'],
    ],
  },
];

export const PNL_ACCOUNT_TYPES = PNL_SECTIONS.flatMap((s) =>
  'types' in s ? s.types : [],
);

export interface ColumnDef {
  key: string;
  label: string;
  /** Extra drill-down filter for this column (e.g. a contact). */
  drill?: Record<string, string | number | number[]>;
}

/** Sums of normal-signed amounts by account id and column key. */
export type AccountColumnSums = Map<number, Map<string, Milli>>;

/**
 * Adds each ledger row to its account under the column `columnOf` returns.
 * The amount is signed by the account's normal balance.
 */
export const sumByAccountAndColumn = (
  rows: LedgerRow[],
  accounts: Map<number, AccountInfo>,
  columnOf: (row: LedgerRow) => string,
): AccountColumnSums => {
  const sums: AccountColumnSums = new Map();
  rows.forEach((row) => {
    const account = accounts.get(row.accountId);
    if (!account) return;
    const key = columnOf(row);
    const byColumn = sums.get(row.accountId) ?? new Map<string, Milli>();
    byColumn.set(
      key,
      (byColumn.get(key) ?? ZERO) +
        normalAmount(row.debit, row.credit, account.normal),
    );
    sums.set(row.accountId, byColumn);
  });
  return sums;
};

type Values = Map<string, Milli>;

const addInto = (target: Values, source: Values, sign: 1 | -1 = 1) => {
  source.forEach((v, k) => {
    target.set(k, (target.get(k) ?? ZERO) + (sign === 1 ? v : -v));
  });
};

interface AccountNode {
  account: AccountInfo;
  children: AccountNode[];
}

const buildTree = (accounts: AccountInfo[]): AccountNode[] => {
  const nodes = new Map<number, AccountNode>();
  accounts.forEach((a) => nodes.set(a.id, { account: a, children: [] }));
  const roots: AccountNode[] = [];
  const sortNodes = (list: AccountNode[]) =>
    list.sort(
      (x, y) =>
        (x.account.code ?? '').localeCompare(y.account.code ?? '') ||
        x.account.name.localeCompare(y.account.name),
    );
  nodes.forEach((node) => {
    const parent = node.account.parentAccountId
      ? nodes.get(node.account.parentAccountId)
      : undefined;
    if (parent) parent.children.push(node);
    else roots.push(node);
  });
  nodes.forEach((n) => sortNodes(n.children));
  return sortNodes(roots);
};

export interface PnlColumnsOptions {
  columns: ColumnDef[];
  totalKey?: string;
  /** Shown rows: 'active' hides accounts that are zero in every column. */
  showRows?: 'active' | 'all' | 'nonzero';
  drill?: DrillBase;
}

/** Collects the account ids of a node and its sub-accounts. */
const subtreeIds = (node: AccountNode): number[] => [
  node.account.id,
  ...node.children.flatMap(subtreeIds),
];

/**
 * Projects per-account, per-column sums onto the P&L layout. Every column of
 * every row is exact; Total is the sum of the other columns.
 */
export const buildPnlColumns = (
  accounts: AccountInfo[],
  sums: AccountColumnSums,
  opts: PnlColumnsOptions,
): { columns: ReportColumn[]; rows: ReportRow[]; netIncome: Values } => {
  const totalKey = opts.totalKey ?? 'total';
  const keys = opts.columns.map((c) => c.key);
  const sectionValues = new Map<string, Values>();
  const rows: ReportRow[] = [];

  const toCells = (values: Values, label: string) => {
    const cells: Record<string, number | string> = { name: label };
    let total = ZERO;
    keys.forEach((k) => {
      const v = values.get(k) ?? ZERO;
      total += v;
      cells[k] = milliToNumber(v);
    });
    cells[totalKey] = milliToNumber(total);
    return { cells, total };
  };

  const isZero = (values: Values) =>
    keys.every((k) => (values.get(k) ?? ZERO) === ZERO);

  const drillFor = (accountIds: number[]) => {
    if (!opts.drill) return undefined;
    const base = {
      ...drillBase(opts.drill),
      accountIds,
    };
    const drill: Record<string, Record<string, any>> = {
      [totalKey]: base,
    };
    opts.columns.forEach((c) => {
      drill[c.key] = { ...base, ...(c.drill ?? {}) };
    });
    return drill;
  };

  const accountRow = (
    node: AccountNode,
  ): { row: ReportRow; values: Values } | null => {
    const own: Values = new Map(sums.get(node.account.id) ?? []);
    const childResults = node.children
      .map(accountRow)
      .filter((x): x is { row: ReportRow; values: Values } => x !== null);
    // Values include every sub-account, even hidden ones.
    const values: Values = new Map(own);
    node.children.forEach((child) => {
      const childTotal = subtreeValues(child);
      addInto(values, childTotal);
    });
    if (opts.showRows !== 'all' && isZero(values)) return null;

    const { cells } = toCells(values, node.account.name);
    const row: ReportRow = {
      id: `account_${node.account.id}`,
      rowType: childResults.length ? 'section' : 'data',
      cells,
      drill: drillFor(subtreeIds(node)),
    };
    if (childResults.length) {
      // QBO shows the parent's own amount as a child row, then "Total <parent>".
      const ownChild =
        !isZero(own) || opts.showRows === 'all'
          ? [
              {
                id: `account_${node.account.id}_own`,
                rowType: 'data' as const,
                cells: toCells(own, node.account.name).cells,
                drill: drillFor([node.account.id]),
              },
            ]
          : [];
      row.children = [...ownChild, ...childResults.map((c) => c.row)];
    }
    return { row, values };
  };

  const subtreeValues = (node: AccountNode): Values => {
    const values: Values = new Map(sums.get(node.account.id) ?? []);
    node.children.forEach((c) => addInto(values, subtreeValues(c)));
    return values;
  };

  PNL_SECTIONS.forEach((section) => {
    if ('types' in section) {
      const sectionAccounts = accounts.filter((a) =>
        section.types.includes(a.accountType),
      );
      const tree = buildTree(sectionAccounts);
      const values: Values = new Map();
      const children: ReportRow[] = [];
      tree.forEach((node) => {
        addInto(values, subtreeValues(node));
        const res = accountRow(node);
        if (res) children.push(res.row);
      });
      sectionValues.set(section.id, values);
      rows.push({
        id: section.id,
        rowType: 'section',
        cells: toCells(values, section.label).cells,
        children,
      });
    } else {
      const values: Values = new Map();
      section.equation.forEach(([sign, id]) =>
        addInto(values, sectionValues.get(id) ?? new Map(), sign),
      );
      sectionValues.set(section.id, values);
      rows.push({
        id: section.id,
        rowType: section.id === 'NET_INCOME' ? 'grand_total' : 'total',
        cells: toCells(values, section.label).cells,
      });
    }
  });

  const columns: ReportColumn[] = [
    { key: 'name', label: '', type: 'text' },
    ...opts.columns.map((c) => ({
      key: c.key,
      label: c.label,
      type: 'money' as const,
    })),
    { key: totalKey, label: 'Total', type: 'money' },
  ];
  return {
    columns,
    rows,
    netIncome: sectionValues.get('NET_INCOME') ?? new Map(),
  };
};
