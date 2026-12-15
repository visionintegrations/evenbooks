import { getExportableService } from '@/modules/Export/decorators/ExportableModel.decorator';
import { AccountsExportable } from '@/modules/Accounts/AccountsExportable.service';
import { BillPaymentsExportable } from '@/modules/BillPayments/queries/BillPaymentsExportable';
import { BillsExportable } from '@/modules/Bills/commands/BillsExportable';
import { CreditNotesExportable } from '@/modules/CreditNotes/commands/CreditNotesExportable';
import { CustomersExportable } from '@/modules/Customers/CustomersExportable';
import { ExpensesExportable } from '@/modules/Expenses/ExpensesExportable';
import { ItemsExportable } from '@/modules/Items/ItemsExportable.service';
import { ManualJournalsExportable } from '@/modules/ManualJournals/commands/ManualJournalExportable';
import { PaymentsReceivedExportable } from '@/modules/PaymentReceived/commands/PaymentsReceivedExportable';
import { SaleEstimatesExportable } from '@/modules/SaleEstimates/SaleEstimatesExportable';
import { SaleInvoicesExportable } from '@/modules/SaleInvoices/commands/SaleInvoicesExportable';
import { SaleReceiptsExportable } from '@/modules/SaleReceipts/commands/SaleReceiptsExportable';
import { VendorCreditsExportable } from '@/modules/VendorCredit/commands/VendorCreditsExportable';
import { VendorsExportable } from '@/modules/Vendors/VendorsExportable';

// The export endpoint resolves a resource's model name to its exportable
// service through this registry. A service missing from it makes
// GET /api/export?resource=... fail for that resource.
describe('exportable services registry', () => {
  it.each([
    ['Account', AccountsExportable],
    ['Customer', CustomersExportable],
    ['Vendor', VendorsExportable],
    ['Item', ItemsExportable],
    ['SaleInvoice', SaleInvoicesExportable],
    ['SaleReceipt', SaleReceiptsExportable],
    ['PaymentReceived', PaymentsReceivedExportable],
    ['SaleEstimate', SaleEstimatesExportable],
    ['CreditNote', CreditNotesExportable],
    ['Bill', BillsExportable],
    ['BillPayment', BillPaymentsExportable],
    ['Expense', ExpensesExportable],
    ['VendorCredit', VendorCreditsExportable],
    ['ManualJournal', ManualJournalsExportable],
  ])('registers the exportable service for %s', (modelName, service) => {
    expect(getExportableService(modelName)).toBe(service);
  });
});
