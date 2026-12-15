import { Inject, Injectable, Optional } from '@nestjs/common';
import { Knex } from 'knex';
import { Account } from '@/modules/Accounts/models/Account.model';
import { AccountRepository } from '@/modules/Accounts/repositories/Account.repository';
import { LedgerStorageService } from '@/modules/Ledger/LedgerStorage.service';
import { SaleInvoice } from '../../models/SaleInvoice';
import { SaleInvoiceWriteoffGL } from './SaleInvoiceWriteoffGL';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { requireHomeCurrency } from '@/modules/ob/Fx/LedgerBalanceGuard';
import { isHomeRate } from '@/modules/ob/Fx/fx-money';

@Injectable()
export class SaleInvoiceWriteoffGLStorage {
  /**
   * @param {LedgerStorageService} ledgerStorage - Ledger storage service.
   * @param {AccountRepository} accountRepository - Account repository.
   * @param {Account} accountModel - Account model.
   * @param {SaleInvoice} saleInvoiceModel - Sale invoice model.
   */
  constructor(
    private readonly ledgerStorage: LedgerStorageService,
    private readonly accountRepository: AccountRepository,

    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: TenantModelProxy<typeof SaleInvoice>,

    @Optional()
    private readonly tenancyContext?: TenancyContext,
  ) {}

  /**
   * Writes the invoice write-off GL entries.
   * @param {number} saleInvoiceId - Sale invoice id.
   * @param {Knex.Transaction} trx - Knex transaction.
   * @returns {Promise<void>}
   */
  public async writeInvoiceWriteoffEntries(
    saleInvoiceId: number,
    trx?: Knex.Transaction,
  ) {
    // Retrieves the sale invoice.
    const saleInvoice = await this.saleInvoiceModel()
      .query(trx)
      .findById(saleInvoiceId)
      .withGraphFetched('writtenoffExpenseAccount');

    // Find or create the A/R account.
    const ARAccount =
      await this.accountRepository.findOrCreateAccountReceivable(
        saleInvoice.currencyCode,
        {},
        trx,
      );
    // Evenbooks P9b: a foreign write-off is posted in the home currency's
    // precision; the ledger guard refuses the commit anyway when it can't be
    // resolved.
    const homeCurrency = isHomeRate(saleInvoice.exchangeRate)
      ? null
      : await requireHomeCurrency(this.tenancyContext);
    const ledger = new SaleInvoiceWriteoffGL(saleInvoice)
      .setARAccountId(ARAccount.id)
      .setHomeCurrency(homeCurrency)
      .getInvoiceWriteoffLedger();

    return this.ledgerStorage.commit(ledger, trx);
  }

  /**
   * Rewrites the invoice write-off GL entries.
   * @param {number} saleInvoiceId - Sale invoice id.
   * @param {Knex.Transaction} trx - Knex transaction.
   * @returns {Promise<void>}
   */
  public async rewriteInvoiceWriteoffEntries(
    saleInvoiceId: number,
    trx?: Knex.Transaction,
  ) {
    await this.revertInvoiceWriteoffEntries(saleInvoiceId, trx);
    await this.writeInvoiceWriteoffEntries(saleInvoiceId, trx);
  }

  /**
   * Reverts the invoice write-off GL entries.
   * @param {number} saleInvoiceId - Sale invoice id.
   * @param {Knex.Transaction} trx - Knex transaction.
   * @returns {Promise<void>}
   */
  public revertInvoiceWriteoffEntries = async (
    saleInvoiceId: number,
    trx?: Knex.Transaction,
  ) => {
    await this.ledgerStorage.deleteByReference(
      saleInvoiceId,
      'InvoiceWriteOff',
      trx,
    );
  };
}
