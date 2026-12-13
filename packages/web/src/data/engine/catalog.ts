/** Engine lists the forms pick from: products & services, tax rates, deposit accounts. */
import { bool, str, toCents } from '@/lib/api/normalize';
import { LIST_LIMIT, type DepositAccount, type Product, type TaxRate } from '../types';
import { request } from './http';

interface RawItem {
  id: number;
  name: string;
  code?: string | null;
  sellable?: boolean | number;
  active?: boolean | number;
  sellPrice?: number | null;
  sellDescription?: string | null;
  sellTaxRateId?: number | null;
}

export function mapItem(i: RawItem): Product {
  return {
    id: String(i.id),
    name: i.name,
    sku: str(i.code) ?? '',
    description: str(i.sellDescription) ?? '',
    rate: toCents(i.sellPrice),
    taxable: i.sellTaxRateId !== null && i.sellTaxRateId !== undefined,
  };
}

export async function listProducts(): Promise<Product[]> {
  const res = await request<{ data: RawItem[] }>('GET', '/api/items', {
    query: { page: 1, page_size: LIST_LIMIT },
  });
  return (res.data ?? [])
    .filter((i) => bool(i.sellable) && (i.active === undefined || bool(i.active)))
    .map(mapItem);
}

interface RawTaxRate {
  id: number;
  name: string;
  rate: number;
  active?: boolean | number;
}

export async function listTaxRates(): Promise<TaxRate[]> {
  const rows = await request<RawTaxRate[]>('GET', '/api/tax-rates');
  return [
    { id: '', label: 'No sales tax', rate: 0 },
    ...rows
      .filter((t) => t.active === undefined || bool(t.active))
      .map((t) => ({ id: String(t.id), label: `${t.name} (${Number(t.rate)}%)`, rate: Number(t.rate) })),
  ];
}

interface RawAccount {
  id: number;
  name: string;
  accountType: string;
  slug?: string;
  active?: boolean | number;
}

/** Bank and cash accounts; Undeposited Funds first (the QBO default for received payments). */
export async function listDepositAccounts(): Promise<DepositAccount[]> {
  const rows = await request<RawAccount[] | { accounts: RawAccount[] }>('GET', '/api/accounts');
  const list = Array.isArray(rows) ? rows : (rows.accounts ?? []);
  return list
    .filter(
      (a) =>
        (a.accountType === 'bank' || a.accountType === 'cash') && (a.active === undefined || bool(a.active)),
    )
    .map((a) => ({ id: String(a.id), name: a.name, isUndepositedFunds: a.slug === 'undeposited-funds' }))
    .sort(
      (a, b) => Number(b.isUndepositedFunds) - Number(a.isUndepositedFunds) || a.name.localeCompare(b.name),
    );
}

/** Company base currency from `/api/organization/current`. */
export async function baseCurrency(): Promise<string> {
  const org = await request<{ metadata?: { baseCurrency?: string } }>('GET', '/api/organization/current');
  return org.metadata?.baseCurrency ?? 'USD';
}
