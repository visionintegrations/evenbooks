import {
  ACCOUNT_DETAIL_TYPES,
  ACCOUNT_DETAIL_TYPE_GROUPS,
  DEFAULT_DETAIL_TYPE_BY_ACCOUNT_TYPE,
} from '../../AccountDetailTypes/AccountDetailTypes.catalogue';
import { cellText, normaliseHeader } from './QboValues';

/** QuickBooks account type label (normalised) -> A3 detail-type group key. */
const TYPE_TO_GROUP: Record<string, string> = {
  bank: 'bank',
  accountsreceivablear: 'accounts_receivable',
  accountsreceivable: 'accounts_receivable',
  othercurrentassets: 'other_current_assets',
  othercurrentasset: 'other_current_assets',
  fixedassets: 'fixed_assets',
  fixedasset: 'fixed_assets',
  otherassets: 'other_assets',
  otherasset: 'other_assets',
  accountspayableap: 'accounts_payable',
  accountspayable: 'accounts_payable',
  creditcard: 'credit_card',
  othercurrentliabilities: 'other_current_liabilities',
  othercurrentliability: 'other_current_liabilities',
  longtermliabilities: 'long_term_liabilities',
  longtermliability: 'long_term_liabilities',
  equity: 'equity',
  income: 'income',
  otherincome: 'other_income',
  costofgoodssold: 'cost_of_goods_sold',
  cogs: 'cost_of_goods_sold',
  expenses: 'expenses',
  expense: 'expenses',
  otherexpense: 'other_expense',
  otherexpenses: 'other_expense',
};

/** The engine type a group uses when the detail type does not pick a more specific one. */
const PRIMARY_TYPE: Record<string, string> = {
  bank: 'bank',
  other_current_assets: 'other-current-asset',
  other_current_liabilities: 'other-current-liability',
  long_term_liabilities: 'long-term-liability',
};

export interface QboAccountTypeMapping {
  /** Engine account_type, or null when the QuickBooks type is unknown. */
  accountType: string | null;
  /** A3 detail type key, or null for the engine default. */
  detailType: string | null;
  warning?: string;
}

/**
 * Maps a QuickBooks account type + detail type onto an engine account type and an A3 detail type.
 * The detail type is matched by label (or key) within the type's group; an unknown one is a warning.
 */
export function mapQboAccountType(
  qboType: string,
  qboDetailType?: string,
): QboAccountTypeMapping {
  const groupKey = TYPE_TO_GROUP[normaliseHeader(qboType)];
  const group = ACCOUNT_DETAIL_TYPE_GROUPS.find((g) => g.key === groupKey);
  if (!group) return { accountType: null, detailType: null };

  const detailText = cellText(qboDetailType);
  const wanted = normaliseHeader(detailText);
  const detail = wanted
    ? ACCOUNT_DETAIL_TYPES.find(
        (d) =>
          d.group === group.key &&
          (normaliseHeader(d.label) === wanted ||
            normaliseHeader(d.key) === wanted),
      )
    : undefined;

  const candidates = detail
    ? group.accountTypes.filter((t) => detail.accountTypes.includes(t))
    : group.accountTypes;
  const accountType =
    (detail &&
      candidates.find(
        (t) => DEFAULT_DETAIL_TYPE_BY_ACCOUNT_TYPE[t] === detail.key,
      )) ||
    (PRIMARY_TYPE[group.key] && candidates.includes(PRIMARY_TYPE[group.key])
      ? PRIMARY_TYPE[group.key]
      : candidates[0]) ||
    group.accountTypes[0];

  const result: QboAccountTypeMapping = {
    accountType,
    detailType: detail ? detail.key : null,
  };
  if (wanted && !detail) {
    result.warning = `Detail type "${detailText}" is not known for ${group.label}; the default is used.`;
  }
  return result;
}

/** Normalised QuickBooks type label is accounts receivable / payable. */
export const isQboReceivableType = (qboType: string) =>
  TYPE_TO_GROUP[normaliseHeader(qboType)] === 'accounts_receivable';
