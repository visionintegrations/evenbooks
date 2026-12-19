/**
 * Evenbooks M3: matches parsed QuickBooks lines to Evenbooks accounts/contacts and compares amounts in cents.
 * Pure: no database, no engine. See docs/evenbooks/design/m3-tie-out.md ("Matching", "Comparison").
 */
import { normaliseHeader } from '../../Migration/qbo/QboValues';
import { centsToString } from '../money';
import {
  EngineAccount,
  EngineContact,
  EngineReport,
  MatchRule,
  ParsedReport,
  QboLine,
  TieOutLine,
  TieOutResult,
  TieOutTotal,
  isAgingReport,
} from '../TieOut.types';

export const OBE_SLUG = 'opening-balance-equity';
export const RE_SLUG = 'retained-earnings';

/** Report totals we compare, in display order, with our own labels. */
export const TOTALS: Record<string, Array<[string, string]>> = {
  'trial-balance': [['total', 'Total debits and credits']],
  'profit-loss': [
    ['income', 'Total income'],
    ['cogs', 'Total cost of goods sold'],
    ['gross_profit', 'Gross profit'],
    ['expenses', 'Total expenses'],
    ['net_operating_income', 'Net operating income'],
    ['other_income', 'Total other income'],
    ['other_expenses', 'Total other expenses'],
    ['net_other_income', 'Net other income'],
    ['net_income', 'Net income'],
  ],
  'balance-sheet': [
    ['assets', 'Total assets'],
    ['liabilities', 'Total liabilities'],
    ['equity', 'Total equity'],
    ['liabilities_equity', 'Total liabilities and equity'],
  ],
  'ar-aging': [['total', 'Total']],
  'ap-aging': [['total', 'Total']],
};

/**
 * The bottom-line totals of each report. A file without one cannot prove the books tie, so a missing
 * grand total is reported as 'missing' (even when Evenbooks shows zero) and the run does not tie.
 */
export const GRAND_TOTALS: Record<string, string[]> = {
  'trial-balance': ['total'],
  'profit-loss': ['net_income'],
  'balance-sheet': ['assets', 'liabilities_equity'],
  'ar-aging': ['total'],
  'ap-aging': ['total'],
};

export interface CompareInput {
  parsed: ParsedReport;
  engine: EngineReport;
  accounts: EngineAccount[];
  contacts: EngineContact[];
  /** Lower-cased M1 external id (full name) -> entity id, for the run's source. */
  links: Map<string, number>;
  /** qbo_key -> account/contact id picked by the user (null = leave unmatched). */
  manual: Record<string, number | null>;
  warnings?: string[];
  /** The program's display name; the default when missing. */
  appName?: string;
}

const key = (s: string) =>
  s
    .split(':')
    .map((p) => normaliseHeader(p))
    .join(':');

const toStrings = (values: bigint[]) => values.map(centsToString);
const nonZero = (values: bigint[]) => values.some((v) => v !== 0n);
const diffOf = (a: bigint[], b: bigint[]) => a.map((v, i) => v - (b[i] ?? 0n));

/** TB rows net to debit - credit, then show on the side they fall. */
const tbPresent = (cents: bigint[]): bigint[] => {
  const net = (cents[0] ?? 0n) - (cents[1] ?? 0n);
  return [net > 0n ? net : 0n, net < 0n ? -net : 0n];
};

const subCentNote = (appName: string) =>
  `The ${appName} amount has a fraction of a cent; it was rounded to the nearest cent (half to even) before comparing.`;

export function compareReport(input: CompareInput): TieOutResult {
  const { parsed, engine } = input;
  const SUB_CENT_NOTE = subCentNote(input.appName ?? 'Evenbooks');
  const report = parsed.report;
  const aging = isAgingReport(report);
  const width = aging ? 6 : report === 'trial-balance' ? 2 : 1;
  const zeros = () => Array.from({ length: width }, () => 0n);
  const qboCents = (line: QboLine) => {
    const raw = line.cents.map((c) => BigInt(c));
    return report === 'trial-balance' ? tbPresent(raw) : raw;
  };

  const lines: TieOutLine[] = [];
  const warnings = [...(input.warnings ?? [])];
  const used = new Set<string>();

  // Indexes for the matching rules.
  const byFullName = new Map<string, EngineAccount[]>();
  const byLeaf = new Map<string, EngineAccount[]>();
  const byCode = new Map<string, EngineAccount>();
  const bySlug = new Map<string, EngineAccount>();
  const accountById = new Map<number, EngineAccount>();
  for (const a of input.accounts) {
    accountById.set(a.id, a);
    const push = (m: Map<string, EngineAccount[]>, k: string) =>
      m.set(k, [...(m.get(k) ?? []), a]);
    push(byFullName, key(a.fullName));
    push(byLeaf, key(a.name));
    if (a.code) byCode.set(String(a.code).trim().toLowerCase(), a);
    if (a.slug) bySlug.set(a.slug, a);
  }
  const contactsByName = new Map<string, EngineContact[]>();
  const contactById = new Map<number, EngineContact>();
  for (const c of input.contacts) {
    if (c.id !== null) contactById.set(c.id, c);
    const k = key(c.name);
    contactsByName.set(k, [...(contactsByName.get(k) ?? []), c]);
  }

  const matchAccount = (
    line: QboLine,
  ): { account: EngineAccount; rule: MatchRule } | null => {
    const free = (a?: EngineAccount) => !!a && !used.has(`a${a.id}`);
    if (line.key in input.manual) {
      const id = input.manual[line.key];
      const a = id === null ? undefined : accountById.get(id);
      return a && free(a) ? { account: a, rule: 'manual' } : null;
    }
    for (const c of line.candidates) {
      const a = accountById.get(input.links.get(c.toLowerCase()) ?? -1);
      if (free(a)) return { account: a as EngineAccount, rule: 'external-id' };
    }
    const n = normaliseHeader(line.name);
    const fixedSlug =
      n === 'openingbalanceequity'
        ? OBE_SLUG
        : n === 'retainedearnings'
          ? RE_SLUG
          : null;
    if (fixedSlug && free(bySlug.get(fixedSlug))) {
      return { account: bySlug.get(fixedSlug) as EngineAccount, rule: 'fixed' };
    }
    for (const c of line.candidates) {
      const hits = (byFullName.get(key(c)) ?? []).filter(free);
      if (hits.length === 1) return { account: hits[0], rule: 'name' };
    }
    const leaf = line.name.split(':').pop() as string;
    const leafHits = (byLeaf.get(key(leaf)) ?? []).filter(free);
    if (leafHits.length === 1)
      return { account: leafHits[0], rule: 'leaf-name' };
    if (line.number) {
      const a = byCode.get(line.number.toLowerCase());
      if (free(a)) return { account: a as EngineAccount, rule: 'number' };
    }
    return null;
  };

  const matchContact = (
    line: QboLine,
  ): { contact: EngineContact; rule: MatchRule } | null => {
    const free = (c?: EngineContact) => !!c && !used.has(`c${key(c.name)}`);
    if (line.key in input.manual) {
      const id = input.manual[line.key];
      const c = id === null ? undefined : contactById.get(id);
      return c && free(c) ? { contact: c, rule: 'manual' } : null;
    }
    for (const cand of line.candidates) {
      const c = contactById.get(input.links.get(cand.toLowerCase()) ?? -1);
      if (free(c)) return { contact: c as EngineContact, rule: 'external-id' };
    }
    for (const cand of [...line.candidates, line.name]) {
      const hits = (contactsByName.get(key(cand)) ?? []).filter(free);
      if (hits.length === 1) return { contact: hits[0], rule: 'name' };
    }
    return null;
  };

  const section = (l: QboLine) => l.sections[0] ?? '';
  const build = (
    l: QboLine,
    rule: MatchRule | null,
    eb: bigint[] | null,
    extra: Partial<TieOutLine>,
  ): TieOutLine => {
    const qbo = qboCents(l);
    const diff = eb ? diffOf(eb, qbo) : null;
    return {
      qbo_key: l.key,
      qbo_label: l.label,
      section: section(l),
      kind: l.kind,
      account_id: null,
      contact_id: null,
      evenbooks_label: null,
      match_rule: rule,
      qbo: toStrings(qbo),
      evenbooks: eb ? toStrings(eb) : [],
      diff: diff ? toStrings(diff) : [],
      status: !eb ? 'unmatched' : nonZero(diff as bigint[]) ? 'diff' : 'match',
      notes: [],
      ...extra,
    };
  };

  let reLine: TieOutLine | null = null;
  let reCents: bigint[] | null = null;
  const qboNetIncome = parsed.lines.find(
    (l) => l.kind === 'computed' && l.totalKey === 'net_income',
  );

  for (const l of parsed.lines) {
    if (l.kind !== 'line') continue;
    if (aging) {
      const hit = matchContact(l);
      if (!hit) {
        lines.push(build(l, null, null, {}));
        continue;
      }
      const k = key(hit.contact.name);
      used.add(`c${k}`);
      const eb = engine.contacts.get(k) ?? zeros();
      const line = build(l, hit.rule, eb, {
        contact_id: hit.contact.id,
        evenbooks_label: hit.contact.name,
      });
      if (engine.subCent.has(`c${k}`)) line.notes.push(SUB_CENT_NOTE);
      lines.push(line);
      continue;
    }
    const hit = matchAccount(l);
    if (!hit) {
      lines.push(build(l, null, null, {}));
      continue;
    }
    used.add(`a${hit.account.id}`);
    const eb = engine.accounts.get(hit.account.id) ?? zeros();
    const line = build(l, hit.rule, eb, {
      account_id: hit.account.id,
      evenbooks_label: hit.account.fullName,
    });
    if (engine.subCent.has(`a${hit.account.id}`))
      line.notes.push(SUB_CENT_NOTE);
    if (report === 'balance-sheet' && hit.account.slug === RE_SLUG) {
      reLine = line;
      reCents = eb;
    }
    lines.push(line);
  }

  // Balance sheet: Retained Earnings and Net Income, separately when both agree, else as one line.
  if (report === 'balance-sheet') {
    const re = bySlug.get(RE_SLUG);
    if (re && !reLine && !used.has(`a${re.id}`)) {
      used.add(`a${re.id}`);
      reCents = engine.accounts.get(re.id) ?? zeros();
    }
    const ebRe = reCents?.[0] ?? 0n;
    const ebNi = engine.netIncome ?? 0n;
    const qbRe = reLine
      ? BigInt((reLine as TieOutLine).qbo[0].replace('.', ''))
      : 0n;
    const qbNi = qboNetIncome ? BigInt(qboNetIncome.cents[0]) : 0n;
    if (qboNetIncome || ebNi !== 0n || ebRe !== 0n || reLine) {
      if (ebRe === qbRe && ebNi === qbNi) {
        if (qboNetIncome) {
          lines.push(
            build(qboNetIncome, 'total', [ebNi], {
              kind: 'computed',
              evenbooks_label: 'Net income',
            }),
          );
        }
      } else {
        if (reLine) lines.splice(lines.indexOf(reLine), 1);
        const qbo = qbRe + qbNi;
        const eb = ebRe + ebNi;
        lines.push({
          qbo_key:
            [reLine?.qbo_key, qboNetIncome?.key].filter(Boolean).join('+') ||
            'combined-equity',
          qbo_label: 'Retained Earnings + Net Income',
          section: qboNetIncome
            ? section(qboNetIncome)
            : (reLine?.section ?? ''),
          kind: 'combined',
          account_id: re?.id ?? null,
          contact_id: null,
          evenbooks_label: 'Retained earnings + net income',
          match_rule: 'combined',
          qbo: [centsToString(qbo)],
          evenbooks: [centsToString(eb)],
          diff: [centsToString(eb - qbo)],
          status: eb === qbo ? 'match' : 'diff',
          notes: [
            'The two reports split retained earnings and net income differently, so they are compared as one equity line.',
          ],
        });
      }
    }
  }

  // Totals.
  const totals: TieOutTotal[] = [];
  for (const [tkey, label] of TOTALS[report]) {
    const eb = engine.totals[tkey] ?? zeros();
    const q = parsed.lines.find(
      (l) =>
        (l.kind === 'total' || l.kind === 'computed') && l.totalKey === tkey,
    );
    if (!q) {
      totals.push({
        key: tkey,
        label,
        qbo: null,
        evenbooks: toStrings(eb),
        diff: null,
        status:
          nonZero(eb) || GRAND_TOTALS[report].includes(tkey)
            ? 'missing'
            : 'match',
      });
      continue;
    }
    const qbo = q.cents.map((c) => BigInt(c));
    const diff = diffOf(eb, qbo);
    totals.push({
      key: tkey,
      label,
      qbo: toStrings(qbo),
      evenbooks: toStrings(eb),
      diff: toStrings(diff),
      status: nonZero(diff) ? 'diff' : 'match',
    });
  }

  let selfBalanced = true;
  if (report === 'balance-sheet') {
    const a = parsed.lines.find((l) => l.totalKey === 'assets');
    const le = parsed.lines.find((l) => l.totalKey === 'liabilities_equity');
    if (a && le && a.cents[0] !== le.cents[0]) {
      selfBalanced = false;
      warnings.push(
        'The uploaded balance sheet does not balance: total assets differ from total liabilities and equity.',
      );
    }
  }
  if (report === 'trial-balance') {
    const t = parsed.lines.find((l) => l.totalKey === 'total');
    if (t && t.cents[0] !== t.cents[1]) {
      selfBalanced = false;
      warnings.push(
        'The uploaded trial balance does not balance: total debits differ from total credits.',
      );
    }
  }

  const matchedLines = lines.filter((l) => l.status !== 'unmatched');
  const unmatchedQbo = lines.filter((l) => l.status === 'unmatched');
  const unmatchedEvenbooks: TieOutResult['unmatched_evenbooks'] = [];
  if (aging) {
    const contactIdByName = new Map(
      input.contacts.map((c) => [key(c.name), c.id]),
    );
    for (const [name, cents] of engine.contacts) {
      if (used.has(`c${name}`) || !nonZero(cents)) continue;
      const contact = input.contacts.find((c) => key(c.name) === name);
      unmatchedEvenbooks.push({
        account_id: null,
        contact_id: contactIdByName.get(name) ?? null,
        label: contact?.name ?? name,
        evenbooks: toStrings(cents),
      });
    }
  } else {
    for (const [id, cents] of engine.accounts) {
      if (used.has(`a${id}`) || !nonZero(cents)) continue;
      unmatchedEvenbooks.push({
        account_id: id,
        contact_id: null,
        label: accountById.get(id)?.fullName ?? `#${id}`,
        evenbooks: toStrings(cents),
      });
    }
  }

  const differences =
    matchedLines.filter((l) => l.status === 'diff').length +
    totals.filter((t) => t.status === 'diff').length;
  const failingUnmatchedQbo = unmatchedQbo.filter((l) =>
    l.qbo.some((v) => !/^-?0\.00$/.test(v)),
  );
  const missingGrand = totals.filter(
    (t) => t.status === 'missing' && GRAND_TOTALS[report].includes(t.key),
  );
  for (const t of missingGrand) {
    warnings.push(
      `The uploaded file has no "${t.label}" row, so the report cannot be shown to tie.`,
    );
  }
  const ties =
    differences === 0 &&
    missingGrand.length === 0 &&
    failingUnmatchedQbo.length === 0 &&
    unmatchedEvenbooks.length === 0 &&
    selfBalanced;

  return {
    report,
    from_date: parsed.fromDate,
    to_date: parsed.toDate as string,
    basis: parsed.basis,
    columns: aging
      ? ['Current', '1-30', '31-60', '61-90', '91+', 'Total']
      : report === 'trial-balance'
        ? ['Debit', 'Credit']
        : ['Total'],
    ties,
    lines: matchedLines,
    totals,
    unmatched_qbo: unmatchedQbo,
    unmatched_evenbooks: unmatchedEvenbooks,
    counts: {
      lines: lines.length,
      matched: matchedLines.length,
      differences,
      unmatched_qbo: unmatchedQbo.length,
      unmatched_evenbooks: unmatchedEvenbooks.length,
    },
    warnings,
  };
}
