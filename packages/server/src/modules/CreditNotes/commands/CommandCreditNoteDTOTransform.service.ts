import { Injectable } from '@nestjs/common';
import { omit } from 'lodash';
import * as moment from 'moment';
import * as composeAsync from 'async/compose';
import * as R from 'ramda';
import { ERRORS } from '../constants';
import { ServiceError } from '@/modules/Items/ServiceError';
import { fromMilli, toMilli } from '@/modules/ob/Billables/Billables.utils';
import { exceedsDocumentAmount } from '@/modules/ob/Fx/document-amount';
import { ItemsEntriesService } from '@/modules/Items/ItemsEntries.service';
import { BranchTransactionDTOTransformer } from '@/modules/Branches/integrations/BranchTransactionDTOTransform';
import { WarehouseTransactionDTOTransform } from '@/modules/Warehouses/Integrations/WarehouseTransactionDTOTransform';
import { BrandingTemplateDTOTransformer } from '../../PdfTemplate/BrandingTemplateDTOTransformer';
import { assocItemEntriesDefaultIndex } from '@/utils/associate-item-entries-index';
import { formatDateFields } from '@/utils/format-date-fields';
import { CreditNoteAutoIncrementService } from './CreditNoteAutoIncrement.service';
import { CreditNote } from '../models/CreditNote';
import { ItemEntry } from '@/modules/TransactionItemEntry/models/ItemEntry';
import { ItemEntriesTaxTransactions } from '@/modules/TaxRates/ItemEntriesTaxTransactions.service';
import { documentTaxWithheld } from '@/modules/ob/SalesTax/documentTax.utils';
import {
  CreateCreditNoteDto,
  CreditNoteEntryDto,
  EditCreditNoteDto,
} from '../dtos/CreditNote.dto';

@Injectable()
export class CommandCreditNoteDTOTransform {
  /**
   * @param {ItemsEntriesService} itemsEntriesService - The items entries service.
   * @param {BranchTransactionDTOTransformer} branchDTOTransform - The branch transaction DTO transformer.
   * @param {WarehouseTransactionDTOTransform} warehouseDTOTransform - The warehouse transaction DTO transformer.
   * @param {BrandingTemplateDTOTransformer} brandingTemplatesTransformer - The branding template DTO transformer.
   * @param {CreditNoteAutoIncrementService} creditNoteAutoIncrement - The credit note auto increment service.
   */
  constructor(
    private readonly itemsEntriesService: ItemsEntriesService,
    private readonly branchDTOTransform: BranchTransactionDTOTransformer,
    private readonly warehouseDTOTransform: WarehouseTransactionDTOTransform,
    private readonly brandingTemplatesTransformer: BrandingTemplateDTOTransformer,
    private readonly creditNoteAutoIncrement: CreditNoteAutoIncrementService,
    // Evenbooks P4a (D1): sales tax, as `CommandSaleInvoiceDTOTransformer` does.
    private readonly taxDTOTransformer: ItemEntriesTaxTransactions,
  ) {}

  /**
   * Transforms the credit/edit DTO to model.
   * @param {ICreditNoteNewDTO | ICreditNoteEditDTO} creditNoteDTO
   * @param {string} customerCurrencyCode -
   */
  public transformCreateEditDTOToModel = async (
    creditNoteDTO: CreateCreditNoteDto | EditCreditNoteDto,
    customerCurrencyCode: string,
    oldCreditNote?: CreditNote,
  ): Promise<CreditNote> => {
    // Retrieve the total amount of the given items entries.
    const amount = this.itemsEntriesService.getTotalItemsEntries(
      creditNoteDTO.entries,
    );
    const isInclusiveTax = !!creditNoteDTO.isInclusiveTax;
    const entriesWithDefaults = await composeAsync(
      // Evenbooks P4a (D1): associate the tax rate from the tax id, then from the tax code.
      this.taxDTOTransformer.assocTaxRateFromTaxIdToEntries,
      this.taxDTOTransformer.assocTaxRateIdFromCodeToEntries,
      this.itemsEntriesService.setItemsEntriesDefaultAccounts,
    )(
      creditNoteDTO.entries.map((entry: CreditNoteEntryDto) => ({
        ...entry,
        referenceType: 'CreditNote',
        isInclusiveTax,
        batches: entry.batches ?? [],
        batchId: entry.batchId ?? null,
      })),
    );
    const entries = R.compose(
      // Remove the tax code from entries (Evenbooks P4a).
      R.map(R.omit(['taxCode'])),
      // Associate the default index to each item entry.
      assocItemEntriesDefaultIndex,
    )(entriesWithDefaults);

    // Evenbooks P4a (D1): the credit's tax is the sum of the line taxes rounded to cents.
    const taxAmountWithheld = documentTaxWithheld(
      (entries as any[]).map((e) =>
        ItemEntry.fromJson({
          quantity: e.quantity,
          rate: e.rate,
          discount: e.discount,
          discountType: e.discountType,
          taxRate: e.taxRate,
          isInclusiveTax,
        } as any),
      ),
    );

    // Retrieves the next credit note number.
    const autoNextNumber = this.creditNoteAutoIncrement.getNextCreditNumber();

    // Determines the credit note number.
    const creditNoteNumber =
      creditNoteDTO.creditNoteNumber ||
      oldCreditNote?.creditNoteNumber ||
      autoNextNumber;

    const initialDTO = {
      ...formatDateFields(omit(creditNoteDTO, ['open', 'attachments']), [
        'creditNoteDate',
      ]),
      creditNoteNumber,
      amount,
      isInclusiveTax,
      taxAmountWithheld,
      currencyCode: customerCurrencyCode,
      exchangeRate: creditNoteDTO.exchangeRate || 1,
      entries,
      ...(creditNoteDTO.open &&
        !oldCreditNote?.openedAt && {
          openedAt: moment().toMySqlDateTime(),
        }),
      // Only initialize usage columns on create; editing must not clobber them.
      ...(!oldCreditNote && {
        refundedAmount: 0,
        invoicesAmount: 0,
      }),
    };
    const asyncDto = (await composeAsync(
      this.branchDTOTransform.transformDTO<CreditNote>,
      this.warehouseDTOTransform.transformDTO<CreditNote>,

      // Assigns the default branding template id to the invoice DTO.
      this.brandingTemplatesTransformer.assocDefaultBrandingTemplate(
        'CreditNote',
      ),
    )(initialDTO)) as CreditNote;

    return asyncDto;
  };

  /**
   * Validate the credit note remaining amount.
   * @param {ICreditNote} creditNote
   * @param {number} amount
   */
  public validateCreditRemainingAmount = (
    creditNote: CreditNote,
    amount: number,
  ) => {
    if (
      exceedsDocumentAmount(
        amount,
        creditNote.creditsRemaining,
        creditNote.currencyCode,
      )
    ) {
      throw new ServiceError(ERRORS.CREDIT_NOTE_HAS_NO_REMAINING_AMOUNT);
    }
  };

  /**
   * Validates the new credit note amount is not smaller than the already
   * refunded and applied-to-invoices amounts.
   * @param {CreditNote} creditNote
   * @param {number} newAmount
   */
  public validateCreditAmountNotBelowUsed = (
    creditNote: CreditNote,
    newAmount: number,
  ) => {
    const usedAmount = fromMilli(
      toMilli(creditNote.refundedAmount) + toMilli(creditNote.invoicesAmount),
    );

    if (exceedsDocumentAmount(usedAmount, newAmount, creditNote.currencyCode)) {
      throw new ServiceError(ERRORS.CREDIT_NOTE_AMOUNT_SMALLER_THAN_USED);
    }
  };
}
