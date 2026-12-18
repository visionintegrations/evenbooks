import { Knex } from 'knex';
import {
  ILedger,
  ILedgerEntry,
  ISaleContactsBalanceQueuePayload,
} from './types/Ledger.types';
import { ACCOUNT_TYPE } from '@/constants/accounts';
import { Inject, Injectable } from '@nestjs/common';
import { Contact } from '../Contacts/models/Contact';
import { Account } from '../Accounts/models/Account.model';
import { TenancyContext } from '../Tenancy/TenancyContext.service';
import { TenantModelProxy } from '../System/models/TenantBaseModel';
import { isEntryAffectingBalance, Ledger } from './Ledger';
import { unitsToNumber } from '../ob/Fx/fx-money';
import {
  CONTACT_BALANCE_SCALE,
  cachedBalanceChange,
} from '../ob/CachedBalances/cachedBalance';

@Injectable()
export class LedgerContactsBalanceStorage {
  constructor(
    private tenancyContext: TenancyContext,

    @Inject(Contact.name)
    private contactModel: TenantModelProxy<typeof Contact>,

    @Inject(Account.name)
    private accountModel: TenantModelProxy<typeof Account>,
  ) {}

  /**
   * Saves the contacts balance.
   * @param {ILedger} ledger
   * @param {Knex.Transaction} trx
   * @returns {Promise<void>}
   */
  public saveContactsBalance = async (
    ledger: ILedger,
    trx?: Knex.Transaction,
  ): Promise<void> => {
    // The cash basis entries are stored in the ledger but excluded from
    // the stored balances mutation since the balances are accrual based.
    const balanceLedger = ledger.filter(isEntryAffectingBalance);

    const effectedContactsIds = balanceLedger.getContactsIds();

    // Evenbooks: sequential, so a failed update (e.g. an InnoDB deadlock) rejects the
    // commit. The upstream async.queue swallowed task errors.
    for (const contactId of effectedContactsIds) {
      await this.saveContactBalance(balanceLedger, contactId, trx);
    }
  };

  /**
   * Saves the contact balance.
   * @param {ISaleContactsBalanceQueuePayload} task
   * @returns {Promise<void>}
   */
  private saveContactBalanceTask = async (
    task: ISaleContactsBalanceQueuePayload,
  ) => {
    const { contactId, ledger, trx } = task;

    await this.saveContactBalance(ledger, contactId, trx);
  };

  /**
   * Keeps the AP/AR ledger entries only.
   * Evenbooks: signed by the A/R or A/P account's own normal side, as the revert
   * does, not by the side the GL builder put on the line.
   * @param {ILedger} ledger
   * @param {Knex.Transaction} trx
   * @returns {Promise<ILedger>}
   */
  private getARAPLedger = async (
    ledger: ILedger,
    trx?: Knex.Transaction,
  ): Promise<ILedger> => {
    const ARAPAccounts = await this.accountModel()
      .query(trx)
      .whereIn('accountType', [
        ACCOUNT_TYPE.ACCOUNTS_RECEIVABLE,
        ACCOUNT_TYPE.ACCOUNTS_PAYABLE,
      ]);
    const normals = new Map(ARAPAccounts.map((a) => [a.id, a.accountNormal]));

    return new Ledger(
      ledger
        .getEntries()
        .filter((entry: ILedgerEntry) => normals.has(entry.accountId))
        .map((entry: ILedgerEntry) => ({
          ...entry,
          accountNormal: normals.get(entry.accountId) ?? entry.accountNormal,
        })),
    );
  };

  /**
   *
   * @param {ILedger} ledger
   * @param {number} contactId
   * @returns {Promise<void>}
   */
  private saveContactBalance = async (
    ledger: ILedger,
    contactId: number,
    trx?: Knex.Transaction,
  ): Promise<void> => {
    const contact = await this.contactModel().query(trx).findById(contactId);
    const tenant = await this.tenancyContext.getTenant(true);

    // Detarmines whether the contact has foreign currency.
    const isForeignContact =
      contact.currencyCode !== tenant?.metadata.baseCurrency;

    // Filters the ledger base on the given contact id.
    const contactLedger = await this.getARAPLedger(
      ledger.whereContactId(contactId),
      trx,
    );

    // Evenbooks: from the amounts as the ledger stores them, in fixed decimals.
    const closingBalance = unitsToNumber(
      cachedBalanceChange(
        contactLedger.getEntries(),
        CONTACT_BALANCE_SCALE,
        isForeignContact ? (contact.currencyCode ?? null) : undefined,
      ),
      CONTACT_BALANCE_SCALE,
    );

    await this.changeContactBalance(contactId, closingBalance, trx);
  };

  /**
   * Changes the contact receiable/payable balance.
   * @param {number} contactId - The contact ID.
   * @param {number} change - The change amount.
   * @returns {Promise<void>}
   */
  private changeContactBalance = (
    contactId: number,
    change: number,
    trx?: Knex.Transaction,
  ) => {
    return this.contactModel()
      .query(trx)
      .changeAmount({ id: contactId }, 'balance', change);
  };
}
