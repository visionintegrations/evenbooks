import { Inject, Injectable } from '@nestjs/common';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Contact } from '@/modules/Contacts/models/Contact';
import { Account } from '@/modules/Accounts/models/Account.model';
import { ExchangeRateResolver } from './ExchangeRateResolver.service';
import { FxSettingsService } from './FxSettings.service';
import { normalizeRateInput } from './fx-money';
import { fxError } from './fx.errors';
import { toIsoDate } from './fx-dates';
import { isRefundAccount } from '@/modules/ob/Refunds/RefundAccountGuard.subscriber';
import {
  collectReferencedIds,
  CREDIT_REFUND_ROUTES,
  DOCUMENT_ROUTES,
  DocumentRule,
  EXPENSE_TABLE,
  ExpenseRule,
  FxRouteRule,
  PaymentCurrencyRule,
  readField,
  readSingleField,
  RECURRING_DOCUMENT_TYPES,
  writeField,
} from './fx-routes';

const blank = (v: unknown) =>
  v === undefined || v === null || v === '' || Number(v) === 0;

/**
 * Evenbooks M8-FX: request-time checks, run before the upstream DTO
 * transformer (which would default a missing rate to 1).
 * - document: rate defaulting (R5) and validation.
 * - contact / account: foreign currency only while multi-currency is on (R6).
 * - foreign-unsupported: Evenbooks flows that post at rate 1 (R7).
 */
@Injectable()
export class FxRequestCheckService {
  constructor(
    private readonly resolver: ExchangeRateResolver,
    private readonly settings: FxSettingsService,
    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
  ) {}

  async apply(rule: FxRouteRule, body: any, params?: any): Promise<void> {
    if (!body || typeof body !== 'object') return;
    switch (rule.kind) {
      case 'document':
        return this.document(rule, body, params);
      case 'expense':
        return this.expense(rule, body, params);
      case 'contact':
      case 'account':
        return this.currencyOwner(body);
      case 'foreign-unsupported':
        return this.foreignUnsupported(body, params);
      case 'foreign-credit-refund':
        return this.foreignCreditRefund(rule, params);
      case 'payment-bundle': {
        // Each payment gets the same checks and rate default as on its own route.
        const docRule: DocumentRule = {
          kind: 'document',
          ...DOCUMENT_ROUTES[rule.documentRoute],
        };
        const value = readSingleField(body, rule.bodyKey);
        const payments = Array.isArray(value) ? value : value ? [value] : [];
        for (const payment of payments) {
          if (payment && typeof payment === 'object') {
            await this.document(docRule, payment);
          }
        }
        return;
      }
    }
  }

  /** R7 (1b): a refund of a foreign credit note / vendor credit is refused (it would post unconverted). */
  private async foreignCreditRefund(rule: FxRouteRule, params?: any) {
    const match = Object.values(CREDIT_REFUND_ROUTES).find(
      (r) => params?.[r.param] !== undefined,
    );
    if (!match) return;
    const id = Number(params[match.param]);
    if (!Number.isInteger(id) || id <= 0) return;
    const base = await this.resolver.baseCurrency();
    if (!base) return;
    const credit = await this.tenantKnex()(match.table).where('id', id).first();
    const ccy = credit?.currency_code ?? credit?.currencyCode;
    if (ccy && ccy !== base) {
      throw fxError(
        'FOREIGN_CURRENCY_NOT_SUPPORTED',
        `Refunds of ${ccy} credits are not supported yet. Apply the credit to an invoice or bill instead.`,
        { currencyCode: ccy, kind: rule.kind },
      );
    }
  }

  /**
   * A recurring run about to create its transaction: documents get the rate
   * at the generated document's date (any rate saved on the template is
   * dropped); other types are refused when they touch a foreign currency.
   */
  async prepareRecurring(txnType: string, dto: any): Promise<void> {
    if (!dto || typeof dto !== 'object') return;
    const rule = RECURRING_DOCUMENT_TYPES[txnType];
    if (!rule) return this.foreignUnsupported(dto);
    writeField(dto, 'exchangeRate', undefined);
    return this.document({ kind: 'document', ...rule }, dto);
  }

  private async document(rule: DocumentRule, body: any, params?: any) {
    const { contactKey, dateKey } = rule;
    // Checked keys must be unambiguous (one alias each).
    readSingleField(body, 'exchangeRate');
    const contactId = Number(readSingleField(body, contactKey));
    if (!Number.isInteger(contactId) || contactId <= 0) return;
    const contact = await this.contactModel()
      .query()
      .findById(contactId)
      .select('id', 'currencyCode');
    if (!contact) return; // the upstream validator reports the missing contact
    const base = await this.resolver.baseCurrency();
    if (rule.payment) {
      await this.paymentCurrencies(
        rule.payment,
        body,
        base,
        contact.currencyCode || base,
      );
    }
    if (!contact.currencyCode || contact.currencyCode === base) {
      writeField(body, 'exchangeRate', 1);
      return;
    }
    const given = readField(body, 'exchangeRate');
    if (!blank(given)) {
      const rate = normalizeRateInput(given);
      if (!rate) {
        throw fxError(
          'INVALID_EXCHANGE_RATE',
          'The exchange rate must be greater than 0 with at most 9 decimals.',
        );
      }
      writeField(body, 'exchangeRate', Number(rate));
      return;
    }
    const kept = await this.storedRateOnEdit(rule, body, params, contactId);
    if (kept) {
      writeField(body, 'exchangeRate', Number(kept));
      return;
    }
    const rate = await this.resolver.resolve(
      contact.currencyCode,
      readField(body, dateKey),
    );
    writeField(body, 'exchangeRate', Number(rate));
  }

  /**
   * On an edit (route with :id) without a rate: the document's stored rate,
   * unless the edit changes its contact or date (then null: resolve again).
   */
  private async storedRateOnEdit(
    rule: DocumentRule,
    body: any,
    params: any,
    contactId: number,
  ): Promise<string | null> {
    const id = Number(params?.[rule.idParam ?? 'id']);
    if (!Number.isInteger(id) || id <= 0) return null;
    const snake = (k: string) =>
      k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    const contactColumn = snake(rule.contactKey);
    const dateColumn = snake(rule.dateKey);
    const row = await this.tenantKnex()(rule.table)
      .where('id', id)
      .first(contactColumn, dateColumn, 'exchange_rate');
    // The tenant knex returns camelCased keys (exchangeRate); readField takes either.
    const storedRate = readField(row, 'exchangeRate');
    if (!row || blank(storedRate)) return null;
    if (Number(readField(row, rule.contactKey)) !== contactId) return null;
    const givenDate = readField(body, rule.dateKey);
    if (
      !blank(givenDate) &&
      toIsoDate(givenDate) !== toIsoDate(readField(row, rule.dateKey))
    ) {
      return null;
    }
    return normalizeRateInput(String(storedRate));
  }

  /**
   * Slice 3: a payment's deposit / payment account is home or the contact's
   * currency, and every settled invoice / bill is in the contact's currency.
   * Otherwise CURRENCY_MISMATCH (fields named snake_case, as the API sends them).
   */
  private async paymentCurrencies(
    rule: PaymentCurrencyRule,
    body: any,
    base: string | null,
    contactCurrency: string | null,
  ) {
    const snake = (k: string) =>
      k.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
    const accountId = Number(readSingleField(body, rule.accountKey));
    const entries = rule.docKey ? readSingleField(body, 'entries') : null;
    const docIds = Array.isArray(entries)
      ? entries.map((e) => Number(readSingleField(e, rule.docKey!)))
      : [];
    if (!base || !contactCurrency) return;
    if (Number.isInteger(accountId) && accountId > 0) {
      const account = await this.accountModel()
        .query()
        .findById(accountId)
        .select('id', 'currencyCode', 'accountType', 'slug');
      const ccy = account?.currencyCode || base;
      // A refund out of A/R, an expense or Undeposited Funds is refused by the
      // refund account check (REFUND_ACCOUNT_INVALID), not as a currency mismatch.
      const checked =
        !!account && (!rule.refundAccount || isRefundAccount(account));
      if (checked && ccy !== base && ccy !== contactCurrency) {
        throw fxError(
          'CURRENCY_MISMATCH',
          `The account must be in ${base} or ${contactCurrency}, not ${ccy}.`,
          {
            field: snake(rule.accountKey),
            accountId,
            currencyCode: ccy,
            allowed: [...new Set([base, contactCurrency])],
          },
        );
      }
    }
    const ids = [
      ...new Set(docIds.filter((id) => Number.isInteger(id) && id > 0)),
    ];
    if (!ids.length || !rule.docTable) return;
    // camelCased by the tenant knex mapper (currencyCode); readField takes either.
    const rows: Array<{ id: number; ccy: string | null }> = (
      await this.tenantKnex()(rule.docTable)
        .whereIn('id', ids)
        .select('id', 'currency_code')
    ).map((r: any) => ({
      id: r.id,
      ccy: (readField(r, 'currencyCode') as string | null) ?? null,
    }));
    const other = rows.find((r) => (r.ccy || base) !== contactCurrency);
    if (other) {
      const ccy = other.ccy || base;
      throw fxError(
        'CURRENCY_MISMATCH',
        `Only ${contactCurrency} documents can be paid here; document ${other.id} is in ${ccy}.`,
        {
          field: 'entries',
          documentId: other.id,
          currencyCode: ccy,
          allowed: [contactCurrency],
        },
      );
    }
  }

  /**
   * fx-3b: an expense or check. Currency: currency_code when sent, else the
   * payment account's when foreign, else the payee's when foreign, else home;
   * written back so the expense stores it. The payment account must be home
   * or that currency, and a foreign payee that currency (CURRENCY_MISMATCH).
   * Rate: 1 at home; foreign: the sent rate, else the stored one on an edit
   * that keeps currency and date, else the stored rate for the payment date
   * (EXCHANGE_RATE_REQUIRED when none).
   */
  private async expense(rule: ExpenseRule, body: any, params?: any) {
    readSingleField(body, 'exchangeRate');
    const sent = readSingleField(body, 'currencyCode');
    const accountId = Number(readSingleField(body, 'paymentAccountId'));
    const payeeId = Number(readSingleField(body, 'payeeId'));
    const base = await this.resolver.baseCurrency();
    if (!base) return;
    const isId = (id: number) => Number.isInteger(id) && id > 0;
    const [account, payee] = await Promise.all([
      isId(accountId)
        ? this.accountModel()
            .query()
            .findById(accountId)
            .select('id', 'currencyCode')
        : undefined,
      isId(payeeId)
        ? this.contactModel()
            .query()
            .findById(payeeId)
            .select('id', 'currencyCode')
        : undefined,
    ]);
    const accountCcy = account?.currencyCode || base;
    const payeeCcy = payee?.currencyCode || base;
    // An edit without currency_code keeps the stored currency while the
    // payment account and payee still fit it (a memo edit keeps a EUR expense EUR).
    const stored = await this.storedExpense(rule, params);
    const storedCcy = stored
      ? (readField(stored, 'currencyCode') as string | null)
      : null;
    const fits = (ccy: string) =>
      (accountCcy === base || accountCcy === ccy) &&
      (payeeCcy === base || payeeCcy === ccy);
    const currency = !blank(sent)
      ? String(sent).toUpperCase()
      : storedCcy && fits(storedCcy)
        ? storedCcy
        : accountCcy !== base
          ? accountCcy
          : payeeCcy;
    const allowed = [...new Set([base, currency])];
    if (account && accountCcy !== base && accountCcy !== currency) {
      throw fxError(
        'CURRENCY_MISMATCH',
        `The payment account must be in ${allowed.join(' or ')}, not ${accountCcy}.`,
        {
          field: 'payment_account_id',
          accountId,
          currencyCode: accountCcy,
          allowed,
        },
      );
    }
    if (payee && payeeCcy !== base && payeeCcy !== currency) {
      throw fxError(
        'CURRENCY_MISMATCH',
        `This payee works in ${payeeCcy}; the expense is in ${currency}.`,
        { field: 'payee_id', payeeId, currencyCode: payeeCcy, allowed },
      );
    }
    await this.expenseLineAccounts(body, accountId, base, currency, allowed);
    writeField(body, 'currencyCode', currency);
    if (currency === base) {
      writeField(body, 'exchangeRate', 1);
      return;
    }
    const given = readField(body, 'exchangeRate');
    if (!blank(given)) {
      const rate = normalizeRateInput(given);
      if (!rate) {
        throw fxError(
          'INVALID_EXCHANGE_RATE',
          'The exchange rate must be greater than 0 with at most 9 decimals.',
        );
      }
      writeField(body, 'exchangeRate', Number(rate));
      return;
    }
    const kept = this.storedExpenseRate(stored, body, currency);
    const rate =
      kept ??
      (await this.resolver.resolve(
        currency,
        readSingleField(body, 'paymentDate'),
      ));
    writeField(body, 'exchangeRate', Number(rate));
  }

  /**
   * Every other account the expense names (category / line accounts) is home
   * or the expense currency, else CURRENCY_MISMATCH (field `categories`).
   */
  private async expenseLineAccounts(
    body: any,
    paymentAccountId: number,
    base: string,
    currency: string,
    allowed: string[],
  ) {
    const ids = collectReferencedIds(body).accountIds.filter(
      (id) => id !== paymentAccountId,
    );
    if (!ids.length) return;
    const rows: Array<{ id: number; currencyCode?: string | null }> =
      await this.accountModel()
        .query()
        .whereIn('id', ids)
        .select('id', 'currencyCode');
    const other = rows.find(
      (r) =>
        !!r.currencyCode &&
        r.currencyCode !== base &&
        r.currencyCode !== currency,
    );
    if (other) {
      throw fxError(
        'CURRENCY_MISMATCH',
        `Account ${other.id} is in ${other.currencyCode}; the expense lines must use ${allowed.join(' or ')} accounts.`,
        {
          field: 'categories',
          accountId: other.id,
          currencyCode: other.currencyCode,
          allowed,
        },
      );
    }
  }

  /** The stored expense on an edit route (currency, payment date, rate), else null. */
  private async storedExpense(rule: ExpenseRule, params: any) {
    if (!rule.idParam) return null;
    const id = Number(params?.[rule.idParam]);
    if (!Number.isInteger(id) || id <= 0) return null;
    const row = await this.tenantKnex()(EXPENSE_TABLE)
      .where('id', id)
      .first('currency_code', 'payment_date', 'exchange_rate');
    return row ?? null;
  }

  /** The stored rate of an edited expense, unless its currency or payment date changes. */
  private storedExpenseRate(
    row: any,
    body: any,
    currency: string,
  ): string | null {
    const storedRate = readField(row, 'exchangeRate');
    if (!row || blank(storedRate)) return null;
    if (readField(row, 'currencyCode') !== currency) return null;
    const givenDate = readSingleField(body, 'paymentDate');
    if (
      !blank(givenDate) &&
      toIsoDate(givenDate) !== toIsoDate(readField(row, 'paymentDate'))
    ) {
      return null;
    }
    return normalizeRateInput(String(storedRate));
  }

  /**
   * fx-3b: the expense DTO as the expense service saves it (any caller: the
   * API after the request check, checks with purchase order lines appended,
   * imports, migrations). Its payment account and every line account are
   * home or the expense currency (currency_code, else home), and a
   * foreign expense carries a rate. CURRENCY_MISMATCH / EXCHANGE_RATE_REQUIRED.
   */
  async checkExpenseDto(dto: any): Promise<void> {
    if (!dto || typeof dto !== 'object') return;
    const base = await this.resolver.baseCurrency();
    if (!base) return;
    const sent = readField(dto, 'currencyCode');
    const currency = blank(sent) ? base : String(sent).toUpperCase();
    const allowed = [...new Set([base, currency])];
    const fits = (ccy?: string | null) => !ccy || allowed.includes(ccy);
    const isId = (id: number) => Number.isInteger(id) && id > 0;
    const paymentAccountId = Number(readField(dto, 'paymentAccountId'));
    const categories = readField(dto, 'categories');
    const lineIds = (Array.isArray(categories) ? categories : []).map((c) =>
      Number(readField(c, 'expenseAccountId')),
    );
    const ids = [...new Set([paymentAccountId, ...lineIds].filter(isId))];
    const rows: Array<{ id: number; currencyCode?: string | null }> = ids.length
      ? await this.accountModel()
          .query()
          .whereIn('id', ids)
          .select('id', 'currencyCode')
      : [];
    const ccyOf = (id: number) => rows.find((r) => r.id === id)?.currencyCode;
    const paymentCcy = ccyOf(paymentAccountId);
    if (!fits(paymentCcy)) {
      throw fxError(
        'CURRENCY_MISMATCH',
        blank(sent)
          ? `The payment account is in ${paymentCcy}. Send currency_code ${paymentCcy} and an exchange_rate for this expense.`
          : `The payment account must be in ${allowed.join(' or ')}, not ${paymentCcy}.`,
        {
          field: 'payment_account_id',
          accountId: paymentAccountId,
          currencyCode: paymentCcy,
          allowed,
        },
      );
    }
    const line = lineIds.find((id) => isId(id) && !fits(ccyOf(id)));
    if (line !== undefined) {
      throw fxError(
        'CURRENCY_MISMATCH',
        `Account ${line} is in ${ccyOf(line)}; the expense lines must use ${allowed.join(' or ')} accounts.`,
        {
          field: 'categories',
          accountId: line,
          currencyCode: ccyOf(line),
          allowed,
        },
      );
    }
    if (currency !== base && blank(readField(dto, 'exchangeRate'))) {
      throw fxError(
        'EXCHANGE_RATE_REQUIRED',
        `Send an exchange_rate for this ${currency} expense.`,
        { currencyCode: currency },
      );
    }
  }

  private async currencyOwner(body: any) {
    const code = readField(body, 'currencyCode');
    if (blank(code)) return;
    const base = await this.settings.baseCurrency();
    if (String(code).toUpperCase() === base) return;
    if (!(await this.settings.isEnabled())) {
      throw fxError(
        'MULTI_CURRENCY_DISABLED',
        'Turn on multi-currency to use a currency other than the home currency.',
        { currencyCode: code },
      );
    }
  }

  private async foreignUnsupported(body: any, params?: any) {
    const { accountIds, contactIds } = collectReferencedIds(body, params);
    if (accountIds.length === 0 && contactIds.length === 0) return;
    const base = await this.resolver.baseCurrency();
    if (!base) return;
    const [accounts, contacts] = await Promise.all([
      accountIds.length
        ? this.accountModel()
            .query()
            .whereIn('id', accountIds)
            .select('id', 'currencyCode')
        : [],
      contactIds.length
        ? this.contactModel()
            .query()
            .whereIn('id', contactIds)
            .select('id', 'currencyCode')
        : [],
    ]);
    const foreign = [...accounts, ...contacts].find(
      (r: { currencyCode?: string | null }) =>
        !!r.currencyCode && r.currencyCode !== base,
    );
    if (foreign) {
      throw fxError(
        'FOREIGN_CURRENCY_NOT_SUPPORTED',
        `This flow works in ${base} only. ${foreign.currencyCode} is not supported here yet.`,
        { currencyCode: foreign.currencyCode },
      );
    }
  }
}
