import { Inject, Injectable } from '@nestjs/common';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Contact } from '@/modules/Contacts/models/Contact';
import { Account } from '@/modules/Accounts/models/Account.model';
import { ExchangeRateResolver } from './ExchangeRateResolver.service';
import { FxSettingsService } from './FxSettings.service';
import { normalizeRateInput } from './fx-money';
import { fxError } from './fx.errors';
import {
  collectReferencedIds,
  FxRouteRule,
  readField,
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
  ) {}

  async apply(rule: FxRouteRule, body: any, params?: any): Promise<void> {
    if (!body || typeof body !== 'object') return;
    switch (rule.kind) {
      case 'document':
        return this.document(rule.contactKey, rule.dateKey, body);
      case 'contact':
      case 'account':
        return this.currencyOwner(body);
      case 'foreign-unsupported':
        return this.foreignUnsupported(body, params);
    }
  }

  private async document(contactKey: string, dateKey: string, body: any) {
    const contactId = Number(readField(body, contactKey));
    if (!Number.isInteger(contactId) || contactId <= 0) return;
    const contact = await this.contactModel()
      .query()
      .findById(contactId)
      .select('id', 'currencyCode');
    if (!contact) return; // the upstream validator reports the missing contact
    const base = await this.resolver.baseCurrency();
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
    const rate = await this.resolver.resolve(
      contact.currencyCode,
      readField(body, dateKey),
    );
    writeField(body, 'exchangeRate', Number(rate));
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
