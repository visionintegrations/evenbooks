import type { Knex } from 'knex';
import { ACCOUNT_TYPES } from '../../../constants/accounts';
import {
  ACCOUNT_BALANCE_SCALE,
  CONTACT_BALANCE_SCALE,
  foreignWork,
  milliToUnits,
  roundWork,
  signedMilli,
} from '../../../modules/ob/CachedBalances/cachedBalance';
import { toScaled } from '../../../modules/ob/Fx/fx-money';

/**
 * Evenbooks: recompute `accounts.amount` and `contacts.balance` from the
 * ledger. Both drifted on edits and reverts while the posting signed them by
 * the side hard-coded on the GL line instead of the account's own side.
 *
 * The rule is the live one (modules/ob/CachedBalances/cachedBalance.ts):
 * - cash-basis rows are left out;
 * - the account's normal side decides the sign;
 * - contacts count only their lines on A/R and A/P accounts;
 * - a foreign account or contact counts only lines in its own currency, at
 *   each line's rate, rounded per reference to the column's scale, as each
 *   document's commit rounded it.
 *
 * Only rows whose value differs are written, so re-running changes nothing.
 * The accounts and contacts are locked before the ledger is read, so a posting
 * in progress is either fully counted or added on top afterwards.
 *
 * The base currency is inferred from the seeded accounts: the organization
 * setting lives in the system database, which a tenant migration can't reach.
 * When it is unknown, a balance that comes out different as home or foreign is
 * left as it is, with a warning.
 */
const BATCH = 5000;
const MAX_IDS = 20;

const NORMALS = new Map<string, string>(
  ACCOUNT_TYPES.map((t) => [t.key as string, t.normal as string]),
);
const CONTROL_TYPES = ['accounts-receivable', 'accounts-payable'];

type Row = Record<string, unknown>;

/** Reads a key from a row whatever case mapping it went through. */
const pick = (row: Row, key: string): unknown => {
  const want = key.toLowerCase().replace(/_/g, '');
  const hit = Object.keys(row).find(
    (k) => k.toLowerCase().replace(/_/g, '') === want,
  );
  return hit === undefined ? undefined : row[hit];
};

const currencyOf = (row: Row): string | null => {
  const code = pick(row, 'currency_code');
  return code === null || code === undefined
    ? null
    : String(code).trim().toUpperCase();
};

/** The currency of the accounts seeded at sign-up, or null when unknown. */
const baseCurrencyOf = (accounts: Row[]): string | null => {
  const codes = new Set(
    accounts
      .filter((a) => pick(a, 'seeded_at'))
      .map(currencyOf)
      .filter(Boolean),
  );
  return codes.size === 1 ? [...codes][0] : null;
};

/** The running balance of one account or contact. */
class Balance {
  private home = 0n;
  private foreign = new Map<string, bigint>();

  constructor(
    private readonly row: Row,
    private readonly column: string,
    private readonly scale: number,
    private readonly base: string | null,
  ) {}

  add(entry: Row, normal: string) {
    const milli = signedMilli(
      { debit: pick(entry, 'debit'), credit: pick(entry, 'credit') },
      normal,
    );
    this.home += milli;
    const currency = currencyOf(this.row);
    const isHome = this.base !== null && currency === this.base;
    if (isHome || currencyOf(entry) !== currency) return;
    const reference = `${pick(entry, 'reference_type')}:${pick(entry, 'reference_id')}`;
    this.foreign.set(
      reference,
      (this.foreign.get(reference) ?? 0n) +
        foreignWork(milli, pick(entry, 'exchange_rate')),
    );
  }

  /** The balance in units of 10^-scale, or null when it can't be decided. */
  private units(): bigint | null {
    const home = milliToUnits(this.home, this.scale);
    if (this.base !== null && currencyOf(this.row) === this.base) return home;
    let foreign = 0n;
    for (const work of this.foreign.values()) {
      foreign += roundWork(work, this.scale);
    }
    return this.base !== null || home === foreign ? foreign : null;
  }

  /** Writes the balance when it differs. False when it can't be decided. */
  async save(knex: Knex, table: string): Promise<boolean> {
    const units = this.units();
    if (units === null) return false;
    const current = pick(this.row, this.column);
    if (toScaled(String(current ?? 0), this.scale) === units) return true;
    const digits = String(units < 0n ? -units : units).padStart(
      this.scale + 1,
      '0',
    );
    const text =
      `${units < 0n ? '-' : ''}${digits.slice(0, -this.scale)}.` +
      digits.slice(-this.scale);
    await knex(table)
      .where('id', pick(this.row, 'id') as number)
      .update({ [this.column]: text });
    return true;
  }
}

/** The company's tenant database name: the company name itself lives in the system database. */
function companyLabel(knex: Knex): string {
  const conn: any = (knex.client as any)?.config?.connection;
  const name = typeof conn === 'object' ? conn?.database : undefined;
  return name ? `company database ${name}` : 'company database (unknown)';
}

export async function up(knex: Knex): Promise<void> {
  const accounts: Row[] = await knex('accounts')
    .select('id', 'account_type', 'currency_code', 'amount', 'seeded_at')
    .forUpdate();
  if (accounts.length === 0) return; // a new company, not seeded yet
  const contacts: Row[] = await knex('contacts')
    .select('id', 'currency_code', 'balance')
    .forUpdate();

  const base = baseCurrencyOf(accounts);
  const types = new Map(
    accounts.map((a) => [
      Number(pick(a, 'id')),
      String(pick(a, 'account_type')),
    ]),
  );
  const accountBalances = new Map(
    accounts
      .filter((a) => NORMALS.has(String(pick(a, 'account_type'))))
      .map((a) => [
        Number(pick(a, 'id')),
        new Balance(a, 'amount', ACCOUNT_BALANCE_SCALE, base),
      ]),
  );
  const contactBalances = new Map(
    contacts.map((c) => [
      Number(pick(c, 'id')),
      new Balance(c, 'balance', CONTACT_BALANCE_SCALE, base),
    ]),
  );

  for (let lastId = 0; ; ) {
    const entries: Row[] = await knex('accounts_transactions')
      .select(
        'id',
        'account_id',
        'contact_id',
        'debit',
        'credit',
        'currency_code',
        'exchange_rate',
        'reference_type',
        'reference_id',
        'basis',
      )
      .where('id', '>', lastId)
      .orderBy('id')
      .limit(BATCH);
    for (const entry of entries) {
      if (pick(entry, 'basis') === 'cash') continue;
      const accountId = Number(pick(entry, 'account_id'));
      const type = types.get(accountId);
      const normal = NORMALS.get(type);
      if (!normal) continue;
      accountBalances.get(accountId)?.add(entry, normal);
      if (CONTROL_TYPES.includes(type)) {
        contactBalances
          .get(Number(pick(entry, 'contact_id') ?? 0))
          ?.add(entry, normal);
      }
    }
    if (entries.length < BATCH) break;
    lastId = Number(pick(entries[entries.length - 1], 'id'));
  }

  for (const [table, balances] of [
    ['accounts', accountBalances],
    ['contacts', contactBalances],
  ] as const) {
    const undecided: number[] = [];
    for (const [id, balance] of balances) {
      if (!(await balance.save(knex, table))) undecided.push(id);
    }
    if (undecided.length > 0) {
      // eslint-disable-next-line no-console
      console.warn(
        `${companyLabel(knex)}: ${table}: ${undecided.length} cached balance(s) not recomputed, the ` +
          `base currency is unknown (ids: ${undecided.slice(0, MAX_IDS).join(', ')}` +
          `${undecided.length > MAX_IDS ? ', ...' : ''}).`,
      );
    }
  }
}

/** No-op on purpose: the values before this migration were wrong. */
export async function down(): Promise<void> {}
