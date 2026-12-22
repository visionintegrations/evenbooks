import { FinancialSheet } from './FinancialSheet';
import { INumberFormatQuery } from '../types/Report.types';

/**
 * A parent account's report node carries the rolled-up sum of its sub-accounts.
 * These helpers work out what was posted to the parent itself, so its row can
 * show that and the "Total" row can show the sum.
 */
const AMOUNT_KEYS = [
  'total',
  'previousPeriod',
  'previousYear',
  'previousPeriodChange',
  'previousYearChange',
];
/** Percentages of a base shared with the sub-accounts, so they subtract. */
const SHARED_BASE_PERCENTAGE_KEYS = [
  'percentageColumn',
  'percentageIncome',
  'percentageExpense',
];
/** Percentage changes: [own key, its base amount, its change amount]. */
const CHANGE_PERCENTAGE_KEYS = [
  ['previousPeriodPercentage', 'previousPeriod', 'previousPeriodChange'],
  ['previousYearPercentage', 'previousYear', 'previousYearChange'],
];

/**
 * Formats own figures as the report formats its account figures. The table
 * classes do not all carry the sheet's formatters, hence a sheet of its own.
 */
class OwnAmountsFormat extends FinancialSheet {
  constructor(numberFormat: INumberFormatQuery, currencyCode: string) {
    super();
    this.numberFormat = numberFormat ?? this.numberFormat;
    this.baseCurrency = currencyCode;
  }
  public amount = (value: number) => this.getAmountMeta(value);
  public percentage = (value: number) => this.getPercentageAmountMeta(value);
  public percentageBasis = (base: number, value: number): number =>
    this.getPercentageBasis(base, value);
}

const round = (value: number) => Math.round(value * 1e8) / 1e8 || 0;

const subtract = (node: any, children: any[], key: string): number =>
  round(
    children.reduce(
      (rest, child) => rest - (child?.[key]?.amount ?? 0),
      node[key].amount,
    ),
  );

const ownFigures = (
  node: any,
  children: any[],
  format: OwnAmountsFormat,
  /** The node's own total across all columns: the base of its row %. */
  rowBase?: number,
): any => {
  const own = { ...node };

  AMOUNT_KEYS.filter((key) => node[key]).forEach((key) => {
    own[key] = {
      ...node[key],
      ...format.amount(subtract(node, children, key)),
    };
  });
  SHARED_BASE_PERCENTAGE_KEYS.filter((key) => node[key]).forEach((key) => {
    own[key] = format.percentage(subtract(node, children, key));
  });
  CHANGE_PERCENTAGE_KEYS.filter(([key]) => node[key]).forEach(
    ([key, base, change]) => {
      own[key] = format.percentage(
        format.percentageBasis(own[base].amount, own[change].amount),
      );
    },
  );
  if (node.percentageRow) {
    own.percentageRow = format.percentage(
      format.percentageBasis(rowBase ?? own.total.amount, own.total.amount),
    );
  }
  if (node.horizontalTotals) {
    own.horizontalTotals = node.horizontalTotals.map((column, index) =>
      ownFigures(
        column,
        children.map((child) => child.horizontalTotals?.[index]),
        format,
        own.total.amount,
      ),
    );
  }
  return own;
};

/** Whether the node has no amount in any column of the report. */
export const isAllZero = (node: any): boolean =>
  AMOUNT_KEYS.every((key) => !node[key]?.amount) &&
  (node.horizontalTotals ?? []).every(isAllZero);

/**
 * The parent account node restated with its own figures, or null when the node
 * is not an account with sub-accounts. `isEmpty` marks a parent with nothing
 * posted to itself in any column.
 */
export const getOwnAmountsNode = (
  node: any,
  numberFormat: INumberFormatQuery,
): { node: any; isEmpty: boolean } | null => {
  const children = (node.children ?? []).filter(
    (child) => child.nodeType === 'ACCOUNT',
  );
  if (node.nodeType !== 'ACCOUNT' || !children.length) return null;

  const format = new OwnAmountsFormat(numberFormat, node.total.currencyCode);
  const own = ownFigures(node, children, format);
  return { node: own, isEmpty: isAllZero(own) };
};
