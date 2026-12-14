/**
 * Evenbooks C1: OFX / QFX / QBO statement parser. Handles OFX 1.x SGML (unclosed leaf tags) and 2.x XML.
 * QFX and QBO files are OFX with vendor-specific header tags, which are ignored.
 */
import { BankFeedError, bankFeedError } from '../BankFeed.errors';
import { parseAmountToMilli } from '../money';
import type { StatementRow } from './types';

export interface OfxStatement {
  currency: string | null;
  accountType: 'bank' | 'credit_card' | null;
  transactions: StatementRow[];
  ledgerBalanceMilli: number | null;
  ledgerBalanceDate: string | null;
}

/** Sniffs the file content: OFX/QFX/QBO (SGML or XML) vs CSV. */
export function detectFormat(content: string): 'ofx' | 'csv' | null {
  const head = content.slice(0, 4096).trimStart();
  if (!head) return null;
  if (/OFXHEADER\s*[:=]/i.test(head) || /<OFX>/i.test(head)) return 'ofx';
  return 'csv';
}

const ENTITIES: Record<string, string> = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

const decode = (s: string) =>
  s
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&(\w+);/g, (m, name) => ENTITIES[name.toLowerCase()] ?? m)
    .trim();

/** Value of a leaf element inside `block`: `<TAG>value` (SGML) or `<TAG>value</TAG>` (XML). */
function leaf(block: string, tag: string): string | null {
  const re = new RegExp(`<${tag}>([^<\\r\\n]*)`, 'i');
  const m = re.exec(block);
  if (!m) return null;
  const v = decode(m[1]);
  return v === '' ? null : v;
}

/** Most transactions one statement file may carry (the 5 MB size cap is enforced before parsing). */
export const MAX_STATEMENT_ROWS = 10_000;

/**
 * Each `<TAG> ... </TAG>` aggregate block (aggregates are closed in both SGML and XML). A linear indexOf
 * scan, not a lazy regex: an open tag with no close tag stops the scan, so unclosed tags cannot make it
 * quadratic. `upper` is `content` upper-cased once by the caller (same length, case-insensitive search).
 */
function blocks(
  content: string,
  tag: string,
  upper = content.toUpperCase(),
  limit = Infinity,
): string[] {
  const open = `<${tag}>`;
  const close = `</${tag}>`;
  const out: string[] = [];
  let pos = 0;
  for (;;) {
    const start = upper.indexOf(open, pos);
    if (start < 0) break;
    const from = start + open.length;
    const end = upper.indexOf(close, from);
    if (end < 0) break;
    if (out.length >= limit) {
      throw bankFeedError(BankFeedError.BANK_FEED_TOO_MANY_ROWS, {
        max: MAX_STATEMENT_ROWS,
      });
    }
    out.push(content.slice(from, end));
    pos = end + close.length;
  }
  return out;
}

/** `YYYYMMDD[HHMMSS[.XXX]][[+-]h:TZ]` → `YYYY-MM-DD` (the date part, as the bank posted it). */
export function parseOfxDate(value: string | null): string | null {
  if (!value) return null;
  const m = /^(\d{4})(\d{2})(\d{2})/.exec(value.trim());
  if (!m) return null;
  const [, y, mo, d] = m;
  const date = new Date(Date.UTC(Number(y), Number(mo) - 1, Number(d)));
  if (
    date.getUTCFullYear() !== Number(y) ||
    date.getUTCMonth() !== Number(mo) - 1 ||
    date.getUTCDate() !== Number(d)
  ) {
    return null;
  }
  return `${y}-${mo}-${d}`;
}

export function parseOfx(content: string): OfxStatement {
  const body = content.replace(/\r\n?/g, '\n');
  const isCard = /<CCSTMTRS>/i.test(body);
  const isBank = /<STMTRS>/i.test(body);
  const statement =
    blocks(body, isCard && !isBank ? 'CCSTMTRS' : 'STMTRS')[0] ?? body;
  const trnBlocks = blocks(
    statement,
    'STMTTRN',
    statement.toUpperCase(),
    MAX_STATEMENT_ROWS,
  );
  if (trnBlocks.length === 0) {
    throw bankFeedError(BankFeedError.BANK_FEED_FILE_EMPTY);
  }
  const transactions = trnBlocks.map((b, i) => {
    const date = parseOfxDate(leaf(b, 'DTPOSTED'));
    const amountMilli = parseAmountToMilli(leaf(b, 'TRNAMT'));
    if (!date || amountMilli === null) {
      throw bankFeedError(BankFeedError.BANK_FEED_OFX_INVALID, {
        transaction: i + 1,
        field: !date ? 'DTPOSTED' : 'TRNAMT',
      });
    }
    const name = leaf(b, 'NAME') ?? leaf(b, 'PAYEE');
    const memo = leaf(b, 'MEMO');
    const checkNumber = leaf(b, 'CHECKNUM');
    return {
      date,
      amountMilli,
      description: name ?? memo ?? '',
      payee: name,
      memo: name ? memo : null,
      fitid: leaf(b, 'FITID'),
      checkNumber,
      referenceNo: checkNumber ?? leaf(b, 'REFNUM'),
    };
  });
  const ledger = blocks(statement, 'LEDGERBAL')[0];
  return {
    currency: leaf(statement, 'CURDEF'),
    accountType: isCard && !isBank ? 'credit_card' : isBank ? 'bank' : null,
    transactions,
    ledgerBalanceMilli: ledger
      ? parseAmountToMilli(leaf(ledger, 'BALAMT'))
      : null,
    ledgerBalanceDate: ledger ? parseOfxDate(leaf(ledger, 'DTASOF')) : null,
  };
}
