/**
 * Engine error parsing. Two shapes reach the client:
 * - service errors: `{ errors: [{ type: 'INVOICE_NUMBER_NOT_UNIQUE', message, statusCode }] }`
 * - DTO validation (class-validator): `{ message: [{ property, constraints: { rule: text } }], statusCode: 400 }`
 *   (sometimes `message` is a plain string or a list of strings).
 * Both become an `ApiError` with a readable message and, where we know the field, per-field messages.
 */

export interface FieldErrors {
  [field: string]: string;
}

export class ApiError extends Error {
  constructor(
    message: string,
    public readonly status: number,
    public readonly codes: string[] = [],
    public readonly fieldErrors: FieldErrors = {},
    /** Service-error payloads by code (e.g. MILEAGE_RATE_MISSING → { dates }). */
    public readonly payloads: Record<string, unknown> = {},
  ) {
    super(message);
    this.name = 'ApiError';
  }
}

/** Known engine error codes → field (form field name) + message in our own words. */
const KNOWN: Record<string, { field?: string; message: string }> = {
  INVOICE_NUMBER_NOT_UNIQUE: { field: 'invoiceNo', message: 'This invoice number is already used.' },
  SALE_INVOICE_NO_NOT_UNIQUE: { field: 'invoiceNo', message: 'This invoice number is already used.' },
  CUSTOMER_NOT_FOUND: { field: 'customerId', message: 'That customer no longer exists.' },
  CONTACT_NOT_FOUND: { field: 'customerId', message: 'That customer no longer exists.' },
  ITEMS_NOT_FOUND: { field: 'lines', message: 'A product or service on this invoice no longer exists.' },
  NOT_SELLABLE_ITEMS: {
    field: 'lines',
    message: 'A product or service on this invoice is not set up for sale.',
  },
  INVALID_PAYMENT_AMOUNT: {
    field: 'entries',
    message: 'A payment is larger than the invoice’s open balance.',
  },
  INVOICES_IDS_NOT_FOUND: { field: 'entries', message: 'An invoice in this payment no longer exists.' },
  INVOICES_NOT_DELIVERED_YET: {
    field: 'entries',
    message: 'An invoice in this payment has not been sent yet.',
  },
  DEPOSIT_ACCOUNT_NOT_FOUND: { field: 'depositAccountId', message: 'Choose an account to deposit to.' },
  DEPOSIT_ACCOUNT_INVALID_TYPE: {
    field: 'depositAccountId',
    message: 'Deposit to must be a bank or cash account.',
  },
  PAYMENT_RECEIVE_NO_EXISTS: { message: 'This payment number is already used.' },
  PAYMENT_TERM_NOT_FOUND: { field: 'termId', message: 'Those terms no longer exist.' },
  PAYMENT_TERM_INACTIVE: { field: 'termId', message: 'Those terms are inactive. Choose other terms.' },
  PAYMENT_TERMS_UNAVAILABLE: { field: 'termId', message: 'Terms are not available on this company yet.' },
  PARENT_CUSTOMER_NOT_FOUND: { field: 'parentId', message: 'The parent customer no longer exists.' },
  PARENT_CUSTOMER_SELF: { field: 'parentId', message: 'A customer can’t be its own parent.' },
  PARENT_CUSTOMER_CYCLE: {
    field: 'parentId',
    message: 'That parent is already one of this customer’s sub-customers.',
  },
  SUB_CUSTOMER_DEPTH_EXCEEDED: { field: 'parentId', message: 'Sub-customers can only go four levels deep.' },
  SUB_CUSTOMER_CURRENCY_MISMATCH: {
    field: 'parentId',
    message: 'A sub-customer must use the same currency as its parent.',
  },
  TAX_EXEMPT_REASON_REQUIRED: { field: 'taxExemptReason', message: 'Choose a tax-exempt reason.' },
  COMPANY_NOT_USABLE: {
    message:
      'You can’t use that company right now, so it can’t be your default. Choose another one, or ask an administrator of the company.',
  },
  CUSTOMER_HAS_SUB_CUSTOMERS: { message: 'This customer has sub-customers. Move or delete them first.' },
  TRANSACTIONS_DATE_LOCKED: { message: 'The books are closed for this date.' },
  // M8b two-step sign-in (design/m8-security-mfa.md §2.7). Our own wording.
  TWO_FACTOR_CODE_INVALID: { field: 'code', message: 'That code didn’t work. Check your app and try again.' },
  TWO_FACTOR_VERIFICATION_FAILED: {
    field: 'code',
    message: 'The password or code didn’t match. Check them and try again.',
  },
  TWO_FACTOR_CHALLENGE_INVALID: { message: 'Your sign-in timed out. Sign in again.' },
  TWO_FACTOR_TOO_MANY_ATTEMPTS: {
    message: 'Too many wrong codes. Wait about 15 minutes, then try again.',
  },
  TWO_FACTOR_ALREADY_ENABLED: { message: 'Two-step verification is already on for your account.' },
  TWO_FACTOR_NOT_ENABLED: { message: 'Two-step verification is not on for your account.' },
  TWO_FACTOR_SETUP_NOT_STARTED: { message: 'The setup expired. Start it again.' },
  TWO_FACTOR_METHOD_UNAVAILABLE: { message: 'That way of signing in isn’t set up for this account.' },
  TWO_FACTOR_ENABLE_OWN_FIRST: {
    message: 'Turn on two-step verification for your own account first, then require it for everyone.',
  },
  TWO_FACTOR_REQUIRED_BY_ORGANIZATION: {
    message: 'A company you belong to requires two-step verification, so it can’t be turned off.',
  },
  TWO_FACTOR_RESET_SELF: { message: 'To change your own two-step verification, use Sign-in & security.' },
  TWO_FACTOR_RESET_NOT_ALLOWED: { message: 'You can’t reset two-step verification for this person.' },
  TWO_FACTOR_RESET_OTHER_COMPANY: {
    message:
      'This person also belongs to a company you don’t manage, so you can’t reset their two-step verification.',
  },
  REAUTH_FAILED: { field: 'password', message: 'Your password or code didn’t match.' },
  TWO_FACTOR_API_KEY_NOT_ALLOWED: { message: 'Two-step settings can’t be changed with an API key.' },
  WEBAUTHN_GOOGLE_REAUTH_REQUIRED: {
    message: 'This account signs in with Google. Confirm with Google again to continue.',
  },
  // G36 passkeys (design/m8-g36-g37-passkeys-google.md §5). Our own wording.
  WEBAUTHN_LAST_METHOD_REQUIRED: {
    message: 'Your company requires two-step verification. Add another method first.',
  },
  WEBAUTHN_VERIFICATION_FAILED: { message: 'That passkey didn’t work here. Try again or use another way.' },
  WEBAUTHN_CHALLENGE_INVALID: { message: 'That took too long. Try again.' },
  WEBAUTHN_CREDENTIAL_NOT_FOUND: { message: 'That passkey is no longer on your account.' },
  // Expenses, bills, bill payments (design/m3-expenses-bills-coa.md).
  payment_account_not_found: { field: 'paymentAccountId', message: 'That payment account no longer exists.' },
  payment_account_has_invalid_type: {
    field: 'paymentAccountId',
    message: 'Pay from a bank, cash or credit card account.',
  },
  expenses_account_has_invalid_type: {
    field: 'lines',
    message:
      'A category line can’t use accounts receivable, accounts payable, opening balance equity or the payment account.',
  },
  EXPENSE_LANDED_COST_LINE_INVALID: {
    field: 'lines',
    message: 'A landed cost line needs an expense account and a positive amount.',
  },
  LANDED_COST_LINE_INVALID: {
    message: 'Only a positive line on an expense account can be spread as landed cost.',
  },
  LANDED_COST_EXCEEDS_SOURCE_STOCK_VALUE: {
    message: 'The amount is more than the value of the stock left of the item the cost is taken from.',
  },
  ENTRIES_ACCOUNT_CURRENCY_INVALID: {
    field: 'lines',
    message: 'A line account must be in the currency of the transaction or in the home currency.',
  },
  EXPENSE_ACCOUNT_CURRENCY_INVALID: {
    field: 'lines',
    message: 'A line account must be in the currency of the transaction or in the home currency.',
  },
  ENTRIES_INVENTORY_ITEM_NEGATIVE: {
    field: 'lines',
    message: 'An inventory item line can’t have a negative quantity or rate.',
  },
  BILL_TOTAL_NEGATIVE: {
    field: 'lines',
    message: 'The bill total can’t be below zero. Use a vendor credit instead.',
  },
  BILLABLE_NEGATIVE_LINE: { field: 'lines', message: 'A negative line can’t be billed to a customer.' },
  some_expenses_not_found: { field: 'lines', message: 'A category on this expense no longer exists.' },
  total_amount_equals_zero: { field: 'lines', message: 'The total must be more than zero.' },
  BILL_NUMBER_EXISTS: { field: 'billNo', message: 'This bill number is already used.' },
  VENDOR_NOT_FOUND: { field: 'vendorId', message: 'That vendor no longer exists.' },
  BILL_ITEMS_NOT_FOUND: { field: 'lines', message: 'A product or service on this bill no longer exists.' },
  NOT_PURCHASABLE_ITEMS: {
    field: 'lines',
    message: 'A product or service on this bill is not set up for purchasing.',
  },
  ENTRIES_ACCOUNT_REQUIRED: { field: 'lines', message: 'Choose a category on every category line.' },
  ENTRIES_ITEM_OR_DESCRIPTION_REQUIRED: {
    field: 'lines',
    message: 'Each line needs a product or a category.',
  },
  PAYMENT_ACCOUNT_NOT_CURRENT_ASSET_TYPE: {
    field: 'paymentAccountId',
    message: 'Pay bills from a bank or cash account.',
  },
  // P10a: classic features kept for companies that used them (ADR-0003).
  BILL_HAS_ASSOCIATED_LANDED_COSTS: {
    message:
      'This bill’s cost was spread to other purchases (landed cost) in the classic app. Remove those allocations in the classic app or through the API first, then try again.',
  },
  BRANCH_ID_REQUIRED: {
    message:
      'This company uses the classic branches feature and the transaction has no branch. Reload and try again.',
  },
  BRANCH_ID_NOT_FOUND: { message: 'The branch for this transaction no longer exists. Reload and try again.' },
  WAREHOUSE_ID_NOT_FOUND: {
    message:
      'This company uses the classic warehouses feature and the warehouse wasn’t found. Reload and try again.',
  },
  // Recurring transactions (B4).
  RECURRING_TEMPLATE_NAME_EXISTS: { field: 'name', message: 'Another template already uses this name.' },
  RECURRING_TEMPLATE_NOT_FOUND: { message: 'That recurring template no longer exists.' },
  RECURRING_END_DATE_INVALID: { field: 'endDate', message: 'The end date is before the start date.' },
  RECURRING_TEMPLATE_PAUSED: { message: 'This template is paused. Resume it first.' },
  RECURRING_TEMPLATE_COMPLETED: { message: 'This template has no occurrences left.' },
  RECURRING_TEMPLATE_UNSCHEDULED: { message: 'Unscheduled templates have no next date. Use it instead.' },
  RECURRING_OCCURRENCE_ALREADY_GENERATED: {
    message: 'That occurrence was just created by someone else. Refresh and try again.',
  },
  RECURRING_JOURNAL_UNBALANCED: {
    message: 'Debits and credits must be equal before the template can be saved.',
  },
  RECURRING_PAYLOAD_INVALID: { message: 'The transaction in this template is not valid.' },
  INVALID_BILL_PAYMENT_AMOUNT: { message: 'A payment is more than the bill’s open balance.' },
  BILLS_NOT_OPENED_YET: { message: 'A selected bill has not been posted yet.' },
  // Chart of accounts.
  account_name_not_unqiue: { field: 'name', message: 'Another account already uses this name.' },
  account_code_not_unique: { field: 'code', message: 'Another account already uses this number.' },
  account_code_required: {
    field: 'code',
    message: 'Enter an account number. This company has account numbers turned on.',
  },
  parent_has_different_type: {
    field: 'parentId',
    message: 'A sub-account must have the same account type as its parent.',
  },
  parent_account_not_found: { field: 'parentId', message: 'The parent account no longer exists.' },
  PARENT_ACCOUNT_EXCEEDED_THE_DEPTH_LEVEL: {
    field: 'parentId',
    message: 'Sub-accounts can’t go any deeper.',
  },
  account_type_not_allowed_to_changed: {
    field: 'accountType',
    message: 'An account’s type can’t be changed.',
  },
  account_predefined: { message: 'This is a built-in account and can’t be changed that way.' },
  ACCOUNT_DETAIL_TYPE_NOT_FOUND: { field: 'detailType', message: 'Choose a detail type from the list.' },
  ACCOUNT_DETAIL_TYPE_NOT_ALLOWED: {
    field: 'detailType',
    message: 'That detail type doesn’t belong to this account type.',
  },
  // Estimates (B2)
  SALE_ESTIMATE_NUMBER_EXISTANCE: { field: 'invoiceNo', message: 'This estimate number is already used.' },
  SALE_ESTIMATE_NO_IS_REQUIRED: { field: 'invoiceNo', message: 'Enter an estimate number.' },
  SALE_ESTIMATE_EXPIRATION_DATE_INVALID: {
    field: 'dueDate',
    message: 'The expiration date is before the estimate date.',
  },
  SALE_ESTIMATE_NOT_FOUND: { message: 'That estimate no longer exists.' },
  ESTIMATE_NOT_FOUND: { message: 'That estimate no longer exists.' },
  SALE_ESTIMATE_CONVERTED_TO_INVOICE: { message: 'This estimate is already converted to an invoice.' },
  ESTIMATE_CLOSED: { message: 'This estimate is closed or converted.' },
  ESTIMATE_LINK_NOT_FOUND: { message: 'This link is not valid. It may have been replaced or turned off.' },
  ESTIMATE_LINK_EXPIRED: { message: 'This link has expired. Ask the sender for a new one.' },
  ESTIMATE_ALREADY_RESPONDED: { message: 'A response to this estimate was already recorded.' },
  ESTIMATE_STATUS_CONVERTED_IS_AUTOMATIC: {
    message: 'Converted is set when the estimate is invoiced; choose another status.',
  },
  ESTIMATE_HAS_INVOICES: { message: 'This estimate has invoices. Delete them first.' },
  ESTIMATE_HAS_PROGRESS_INVOICES: { message: 'This estimate has invoices. Delete them first.' },
  ESTIMATE_LINE_BELOW_INVOICED: {
    field: 'lines',
    message: 'A line is now less than what is already invoiced.',
  },
  ESTIMATE_CONVERTED_LINES_LOCKED: { field: 'lines', message: 'Lines of a converted estimate can’t change.' },
  ESTIMATE_CUSTOMER_LOCKED: { field: 'customerId', message: 'The customer can’t change once invoiced.' },
  INVOICE_CUSTOMER_LOCKED: { field: 'customerId', message: 'The customer must match the estimate’s.' },
  ESTIMATE_INVALID_ACCEPTED_DATE: { message: 'Enter a valid accepted date.' },
  PROGRESS_INVOICE_EXCEEDS_REMAINING: {
    message: 'An amount is more than what is left to invoice on that line.',
  },
  PROGRESS_INVOICE_NOTHING_TO_INVOICE: { message: 'There is nothing left to invoice.' },
  PROGRESS_INVOICE_LINE_NOT_FOUND: { message: 'An estimate line no longer exists. Reload and try again.' },
  PROGRESS_INVOICE_INVENTORY_PARTIAL: {
    message: 'Inventory lines can only be invoiced in full, not in part.',
  },
  PROGRESS_INVOICE_INVALID_PERCENTAGE: { message: 'Enter a percentage above 0 and up to 100.' },
  // Delayed charges and credits, statements (B3)
  DELAYED_TRANSACTION_NOT_FOUND: { message: 'That delayed charge or credit no longer exists.' },
  DELAYED_TRANSACTION_CLOSED: { message: 'This one is already on an invoice and can’t change.' },
  DELAYED_TRANSACTION_NOT_OPEN: { message: 'A picked charge or credit is already on another invoice.' },
  DELAYED_TRANSACTION_CUSTOMER_MISMATCH: {
    message: 'A picked charge or credit belongs to another customer.',
  },
  DELAYED_TRANSACTION_CHANGED: { message: 'A picked charge or credit changed meanwhile. Try again.' },
  DELAYED_TRANSACTION_NO_EXISTS: { field: 'number', message: 'This number is already used.' },
  DELAYED_LINES_REQUIRED: { field: 'lines', message: 'Add at least one line.' },
  DELAYED_LINE_INVALID: {
    field: 'lines',
    message: 'Every line needs a product or service for sale and a quantity and rate above zero.',
  },
  DELAYED_CREDIT_INVENTORY_ITEM: { field: 'lines', message: 'A delayed credit can’t use an inventory item.' },
  DELAYED_CREDIT_EXCEEDS_INVOICE: { message: 'The picked credits are more than the invoice total.' },
  STATEMENT_DATE_RANGE_INVALID: { message: 'The start date is after the end date.' },
  STATEMENT_NO_CUSTOMERS: { message: 'No customers match these settings.' },
  PDF_RENDER_FAILED: { message: 'The PDF service is unavailable. Try again later.' },
  // M7-3b billable expenses.
  BILLABLE_DISABLED: {
    field: 'lines',
    message: 'Billable expenses are turned off. Turn them on in Settings → Expenses.',
  },
  BILLABLE_CUSTOMER_REQUIRED: { field: 'lines', message: 'Choose a customer for every billable line.' },
  BILLABLE_INVENTORY_ITEM: {
    field: 'lines',
    message: 'Inventory items can’t be billable. Untick Billable on that line.',
  },
  BILLABLE_LINE_BILLED: {
    field: 'lines',
    message:
      'A billable line is already on a customer invoice, so its amount, category, customer and Billable box can’t change. Void that invoice first.',
  },
  BILLABLE_CHARGE_NOT_FOUND: { message: 'A picked billable expense no longer exists.' },
  BILLABLE_CHARGE_NOT_OPEN: { message: 'A picked billable expense is already on another invoice.' },
  BILLABLE_CUSTOMER_MISMATCH: { message: 'A picked billable expense belongs to another customer.' },
  BILLABLE_CURRENCY_MISMATCH: {
    message: 'A picked billable expense is in a different currency from this invoice.',
  },
  BILLABLE_CHARGE_CHANGED: { message: 'A picked billable expense changed meanwhile. Pick it again.' },
  BILLABLE_MARKUP_INVALID: { message: 'The markup must be between 0 and 1000 %.' },
  // Mileage (M7-3d; design/m7-po-1099-mileage.md).
  TRIP_NOT_FOUND: { message: 'That trip no longer exists.' },
  TRIP_BILLED: {
    message:
      'This trip is on an invoice, so its date, vehicle, miles, type, customer and Billable box are fixed. Void the invoice to change them.',
  },
  TRIP_MILES_INVALID: { field: 'miles', message: 'Enter miles above 0, with up to 2 decimal places.' },
  TRIP_BILLABLE_NEEDS_CUSTOMER: { field: 'customerId', message: 'Pick the customer to bill for this trip.' },
  TRIP_PERSONAL_NOT_BILLABLE: {
    field: 'billable',
    message: 'A personal trip can’t be billed to a customer.',
  },
  TRIP_CUSTOMER_NOT_FOUND: { field: 'customerId', message: 'That customer no longer exists.' },
  MILEAGE_RATE_MISSING: {
    message: 'Some business trips fall before your first mileage rate. Add a rate that covers those dates.',
  },
  MILEAGE_RATE_NOT_FOUND: { message: 'That mileage rate no longer exists.' },
  MILEAGE_RATE_INVALID: {
    field: 'ratePerMile',
    message: 'Enter a rate above 0, with up to 4 decimal places.',
  },
  MILEAGE_RATE_DUPLICATE_DATE: { field: 'effectiveFrom', message: 'A rate already starts on this date.' },
  MILEAGE_ACCOUNT_INVALID: {
    field: 'billableIncomeAccountId',
    message: 'That income account no longer exists.',
  },
  MILEAGE_DATES_INVALID: { message: 'The end date is before the start date.' },
  VEHICLE_NOT_FOUND: { field: 'vehicleId', message: 'That vehicle no longer exists.' },
  VEHICLE_NAME_REQUIRED: { field: 'name', message: 'Enter a name for the vehicle.' },
  VEHICLE_INACTIVE: {
    field: 'vehicleId',
    message: 'This vehicle is inactive. Make it active to log new trips with it.',
  },
  VEHICLE_IN_USE: {
    message: 'This vehicle has trips logged, so it can’t be deleted. Make it inactive to hide it instead.',
  },
  CUSTOMER_HAS_TRIPS: {
    message:
      'This customer has trips logged. Take the customer off those trips first, or make the customer inactive.',
  },
  // M7d online payment refunds (design/m7d-refunds-fees.md).
  PAYMENT_REFUND_AMOUNT_INVALID: {
    field: 'amount',
    message: 'Enter an amount more than zero, in whole cents.',
  },
  PAYMENT_REFUND_EXCEEDS_BALANCE: {
    field: 'amount',
    message: 'That is more than is left to refund on this payment.',
  },
  PAYMENT_REFUND_IN_PROGRESS: {
    message: 'A refund for this payment is already on its way. Wait for it to finish.',
  },
  CREDIT_NOTE_CUSTOMER_CHANGE_NOT_ALLOWED: {
    field: 'customerId',
    message: 'This credit has already been applied or refunded, so you can’t change its customer.',
  },
  VENDOR_CREDIT_VENDOR_CHANGE_NOT_ALLOWED: {
    field: 'vendorId',
    message: 'This credit has already been applied or refunded, so you can’t change its vendor.',
  },
  PAYMENT_ALREADY_REFUNDED: { message: 'This payment has already been refunded in full.' },
  PAYMENT_NOT_REFUNDABLE: { message: 'This payment can’t be refunded from here.' },
  PAYMENT_PROVIDER_UNAVAILABLE: {
    message: 'The payment provider isn’t set up on this server, so refunds can’t be sent from here.',
  },
  PAYMENT_REFUND_FAILED: {
    message: 'The payment provider didn’t accept the refund. Nothing was changed; try again later.',
  },
  PAYMENT_INTENT_NOT_FOUND: { message: 'This online payment no longer exists.' },
  // M7-3c purchase orders.
  PO_NOT_FOUND: { message: 'That purchase order no longer exists.' },
  PO_LINE_NOT_FOUND: { message: 'A purchase order line you picked no longer exists. Open the list again.' },
  PO_CLOSED: { message: 'That purchase order is closed. Re-open it first to receive more against it.' },
  PO_LINE_CLOSED: { message: 'A purchase order line you picked is closed. Re-open it first.' },
  PO_VENDOR_MISMATCH: { message: 'That purchase order is for a different vendor.' },
  PO_CURRENCY_MISMATCH: { message: 'That purchase order is in a different currency from this transaction.' },
  PO_NUMBER_EXISTS: {
    field: 'poNumber',
    message: 'Another purchase order already uses this number. Pick another, or leave it blank.',
  },
  PO_NUMBER_REQUIRED: { field: 'poNumber', message: 'Enter a purchase order no.' },
  PO_LINES_REQUIRED: { field: 'lines', message: 'Add at least one category or item line.' },
  PO_LINE_INVALID: {
    field: 'lines',
    message: 'One of the lines is incomplete. Check each line and try again.',
  },
  PO_HAS_RECEIPTS: {
    message:
      'Part of this purchase order is already on a bill or expense, so it can’t be deleted. Close it instead.',
  },
  PO_LINE_BELOW_RECEIVED: {
    field: 'lines',
    message:
      'A line can’t go below what has already been received, and its product or category can’t change once received.',
  },
  PO_ITEM_NEEDS_BILL: {
    message: 'Inventory items on a purchase order can only be received on a bill, so stock is counted.',
  },
  PO_CHANGED: { message: 'The purchase order changed meanwhile. Open the list again and re-add the lines.' },
  PO_VENDOR_NOT_FOUND: { field: 'vendorId', message: 'Choose a vendor that still exists.' },
  // M8 P1 get in: sign-up, password reset, invitations, company setup (design/m8-p1-get-in.md).
  EMAIL_EXISTS: {
    field: 'email',
    message: 'An account already uses this email. Sign in or reset your password.',
  },
  SIGNUP_RESTRICTED: {
    message: 'New accounts are turned off on this server. Ask your administrator for an invitation.',
  },
  SIGNUP_RESTRICTED_NOT_ALLOWED: {
    field: 'email',
    message: 'This server doesn’t accept sign-ups from that email.',
  },
  SIGNUP_CONFIRM_TOKEN_INVALID: { message: 'This confirmation link isn’t valid or was already used.' },
  USER_ALREADY_VERIFIED: { message: 'Your email is already confirmed.' },
  TOKEN_INVALID: { message: 'This reset link isn’t valid or was already used.' },
  TOKEN_EXPIRED: { message: 'This reset link has expired.' },
  USER_NOT_FOUND: { message: 'This reset link isn’t valid or was already used.' },
  INVITE_TOKEN_INVALID: {
    message: 'This invitation is no longer valid. Ask the person who invited you to send a new one.',
  },
  TENANT_ALREADY_BUILT: { message: 'Your company is already set up.' },
  TENANT_IS_BUILDING: { message: 'Your company is being set up.' },
  // M8 add a company (design/m8-create-company.md, ob/Companies).
  EMAIL_NOT_CONFIRMED: { message: 'Confirm your email before adding a company.' },
  COMPANY_LIMIT_REACHED: {
    message: 'You’ve reached the most companies one sign-in can own here. Ask your administrator.',
  },
  COMPANY_CREATION_UNAVAILABLE: {
    message: 'Adding companies can’t be checked right now. Try again in a few minutes.',
  },
  COMPANY_SUSPENDED: {
    message:
      'This company is suspended by the person who runs this server. Choose another company, or ask them to restore it.',
  },
  COMPANY_BUILD_IN_PROGRESS: { message: 'Another company is still being set up. Wait for it to finish.' },
  COMPANY_CREATE_BUSY: { message: 'A company is already being added for you. Try again in a moment.' },
  SIGNED_IN_SESSION_REQUIRED: { message: 'Sign in to add or change companies.' },
  // M8 P2 bank deposits (ob/bank-deposits).
  DEPOSIT_EMPTY: { field: 'items', message: 'Tick a payment or add funds to deposit.' },
  DEPOSIT_TOTAL_NOT_POSITIVE: { field: 'total', message: 'The deposit total must be more than zero.' },
  DEPOSIT_ACCOUNT_INVALID: {
    field: 'depositAccountId',
    message: 'Deposit into an active bank or cash account other than Undeposited Funds.',
  },
  DEPOSIT_ACCOUNT_CURRENCY_UNSUPPORTED: {
    field: 'depositAccountId',
    message: 'Only accounts in your home currency can take a deposit for now.',
  },
  DEPOSIT_LINE_ACCOUNT_INVALID: {
    field: 'lines',
    message:
      'An added line uses an account a deposit can’t post to (A/R, A/P, Undeposited Funds or the deposit account).',
  },
  DEPOSIT_LINE_AMOUNT_INVALID: { field: 'lines', message: 'An added line has an amount that isn’t valid.' },
  DEPOSIT_LINE_CONTACT_INVALID: {
    field: 'lines',
    message: 'The “Received from” name on a line no longer exists.',
  },
  CASH_BACK_INVALID: { field: 'cashBack', message: 'Check the cash back account and amount.' },
  DEPOSIT_DATE_BEFORE_ITEM: {
    field: 'depositDate',
    message: 'The deposit date can’t be before a payment in it.',
  },
  UNDEPOSITED_ITEM_ALREADY_DEPOSITED: {
    field: 'items',
    message: 'A ticked payment was already deposited. Reload the list and try again.',
  },
  UNDEPOSITED_ITEM_DUPLICATE: { field: 'items', message: 'A payment was ticked twice.' },
  UNDEPOSITED_ITEM_NOT_IN_UNDEPOSITED_FUNDS: {
    field: 'items',
    message: 'A ticked payment is no longer waiting in Undeposited Funds.',
  },
  // M8 P2 transfers and credit card payments (ob/transfers).
  TRANSFER_SAME_ACCOUNT: { field: 'toAccountId', message: 'The two accounts must be different.' },
  TRANSFER_AMOUNT_INVALID: {
    field: 'amount',
    message: 'Enter an amount more than zero with at most two decimals.',
  },
  TRANSFER_FROM_ACCOUNT_INVALID: {
    field: 'fromAccountId',
    message: 'That account can’t send this money. Choose an active bank, cash or credit card account.',
  },
  TRANSFER_TO_ACCOUNT_INVALID: {
    field: 'toAccountId',
    message: 'That account can’t receive this money. Check the account type.',
  },
  TRANSFER_CURRENCY_UNSUPPORTED: {
    field: 'fromAccountId',
    message: 'Both accounts must be in your home currency for now.',
  },
  POSTED_DOCUMENT_CANNOT_BE_DELETED: { message: 'Posted transactions can’t be deleted. Void it instead.' },
  // M8 P2 credit card credits (ob/credit-card-credits).
  CARD_CREDIT_NOT_FOUND: { message: 'This credit card credit no longer exists.' },
  CARD_CREDIT_ALREADY_VOIDED: { message: 'This credit card credit is already voided.' },
  CARD_CREDIT_EMPTY: { field: 'lines', message: 'Add at least one category line.' },
  CARD_CREDIT_TOTAL_NOT_POSITIVE: { field: 'lines', message: 'The total must be more than zero.' },
  CARD_CREDIT_ACCOUNT_INVALID: {
    field: 'cardAccountId',
    message: 'Choose an active credit card account.',
  },
  CARD_CREDIT_CURRENCY_UNSUPPORTED: {
    field: 'cardAccountId',
    message: 'Only credit cards in your home currency can take a credit for now.',
  },
  CARD_CREDIT_LINE_ACCOUNT_INVALID: {
    field: 'lines',
    message: 'A category line uses an account a credit can’t post to (the card itself, A/R or A/P).',
  },
  CARD_CREDIT_LINE_AMOUNT_INVALID: {
    field: 'lines',
    message: 'A category line has an amount that isn’t valid.',
  },
  CARD_CREDIT_PAYEE_INVALID: { field: 'payeeId', message: 'Choose a vendor as the payee.' },
  // M8 P5 users, roles and profile (design/m8-p5-users-profile.md). USER_NOT_FOUND is reworded in engine/members.ts.
  MEMBERS_ADMIN_REQUIRED: { message: 'Only an admin can add or change users and roles.' },
  MEMBERS_ID_INVALID: { message: 'That user or role reference isn’t valid. Refresh the page and try again.' },
  EMAIL_READ_ONLY: {
    field: 'email',
    message: 'This person already accepted the invitation, so their email can’t be changed.',
  },
  EMAIL_ALREADY_EXISTS: { field: 'email', message: 'Another user already has this email.' },
  LAST_ADMIN_REQUIRED: {
    message:
      'The company needs at least one other active Admin first. Make someone else an Admin, then try again.',
  },
  CANNOT_DELETE_SELF: { message: 'You can’t delete your own user. Ask another admin to do it.' },
  MEMBER_OUTRANKS_YOU: { message: 'Only the company owner can change the owner’s user.' },
  OWNER_CANNOT_BE_REMOVED: { message: 'The company owner can’t be deleted or made inactive.' },
  OWNER_MUST_STAY_ADMIN: { field: 'roleId', message: 'The company owner always keeps the Admin role.' },
  CANNOT_AUTHORIZED_USER_MUTATE_ROLE: { field: 'roleId', message: 'You can’t change your own role.' },
  CANNOT_DELETE_LAST_USER: { message: 'A company needs at least one user, so this one can’t be deleted.' },
  USER_HAS_ASSOCIATED_TRANSACTIONS: {
    message:
      'This user entered credit memos or vendor credits, so they can’t be deleted. Make them inactive instead.',
  },
  USER_SAME_THE_AUTHORIZED_USER: { message: 'You can’t make your own user inactive.' },
  USER_ALREADY_INACTIVE: { message: 'This user is already inactive.' },
  USER_ALREADY_ACTIVE: { message: 'This user is already active.' },
  USER_RECENTLY_INVITED: {
    message: 'The invitation was sent a moment ago. Wait a few minutes, then send it again.',
  },
  ROLE_NOT_FOUND: { message: 'That role no longer exists. Refresh the list.' },
  ROLE_PREFINED: { message: 'Built-in roles can’t be changed or deleted. Create a custom role instead.' },
  INVALIDATE_PERMISSIONS: {
    message: 'One of the permissions isn’t recognised. Reload the page and try again.',
  },
  CANNT_DELETE_ROLE_ASSOCIATED_TO_USERS: {
    message: 'Some users still have this role. Give them another role first.',
  },
  CURRENT_PASSWORD_INVALID: { field: 'currentPassword', message: 'Your current password isn’t right.' },
  PASSWORD_UNCHANGED: {
    field: 'newPassword',
    message: 'Pick a new password that is different from your current one.',
  },
  PASSWORD_API_KEY_NOT_ALLOWED: {
    message: 'Passwords can only be changed from a signed-in session, not an API key.',
  },
  // M8-FX slice 2 (design/m8-fx-multi-currency.md). Our own wording.
  MULTI_CURRENCY_DISABLED: {
    field: 'currency',
    message: 'Multi-currency is off. Turn it on in Settings → Advanced to use another currency.',
  },
  MULTI_CURRENCY_IN_USE: {
    message: 'Multi-currency has to stay on: customers, vendors or accounts already use other currencies.',
  },
  INVALID_EXCHANGE_RATE: {
    field: 'rate',
    message: 'Enter a rate above 0 with no more than 9 decimal places.',
  },
  EXCHANGE_RATE_EXISTS: {
    field: 'date',
    message: 'This currency already has a rate on that date. Edit that rate instead.',
  },
  EXCHANGE_RATE_IN_USE: { message: 'Transactions use this rate, so it can’t be deleted. Edit it instead.' },
  EXCHANGE_RATE_NOT_FOUND: { message: 'That rate no longer exists.' },
  EXCHANGE_RATE_HOME_CURRENCY: { message: 'The home currency doesn’t need a rate: it is always 1.' },
  CURRENCY_CODE_EXISTS: { field: 'code', message: 'That currency is already in your list.' },
  CANNOT_DELETE_BASE_CURRENCY: { message: 'The home currency can’t be removed.' },
  // M8-FX slice 3.
  CURRENCY_IN_USE: { message: 'This currency is still in use, so it can’t be removed.' },
  EXCHANGE_RATE_REQUIRED: {
    field: 'exchangeRate',
    message: 'There is no stored rate for this currency on this date. Enter the exchange rate.',
  },
  FOREIGN_CURRENCY_NOT_SUPPORTED: {
    message: 'This kind of transaction can only use your home currency for now.',
  },
  WITHDRAWAL_ACCOUNT_CURRENCY_INVALID: {
    message: 'Pay from an account in your home currency or in the vendor’s currency.',
  },
  CURRENCY_MISMATCH: {
    message:
      'The documents and accounts in one transaction must share its currency (or use your home currency).',
  },
  // fx-3b.
  AMBIGUOUS_FIELD: {
    message: 'The app sent the same field twice, so nothing was saved. Reload the page and try again.',
  },
  TIME_FOREIGN_CURRENCY_UNSUPPORTED: {
    message: 'Billable time can’t be added to an invoice in another currency yet.',
  },
  ACCOUNT_TYPE_NOT_SUPPORTS_MULTI_CURRENCY: {
    field: 'currency',
    message: 'Only cash, bank and credit card accounts can use another currency.',
  },
  ACCOUNT_CURRENCY_NOT_SAME_PARENT_ACCOUNT: {
    field: 'currency',
    message: 'A sub-account must use the same currency as its parent account.',
  }, // M8-FX slice 4: revaluation and gain/loss reports.
  FX_REVALUATION_NOTHING_TO_POST: {
    message: 'Nothing changes at these rates on this date, so there is nothing to post.',
  },
  FX_REVALUATION_ALREADY_POSTED: {
    message: 'A revaluation for this date was just posted by someone else. Refresh to see it.',
  },
  FX_REVALUATION_ALREADY_VOIDED: { message: 'This revaluation is already voided.' },
  FX_REVALUATION_NOT_FOUND: { message: 'That revaluation no longer exists.' },
  FX_REVALUATION_RATE_UNUSED: { message: 'Nothing is open in one of these currencies on this date.' },
  FX_REVALUATION_INVALID_CURRENCY_CODE: { message: 'A currency code must be three letters.' },
  FX_REVALUATION_INVALID_DATE: { message: 'Enter a valid date.' },
  FX_REVALUATION_INVALID_DATE_RANGE: { message: 'The start date is after the end date.' },
  FX_REVALUATION_UNBALANCED: {
    message: 'The revaluation entry would not balance, so nothing was posted. Contact support.',
  },
};

/** DTO property (engine, camelCase) → form field, where they differ. */
const PROPERTY_FIELD: Record<string, string> = {
  displayName: 'displayName',
  invoiceNo: 'invoiceNo',
  invoiceDate: 'invoiceDate',
  dueDate: 'dueDate',
  customerId: 'customerId',
  entries: 'lines',
  referenceNo: 'poNumber',
  email: 'email',
  paymentDate: 'paymentDate',
  amount: 'amount',
  depositAccountId: 'depositAccountId',
  creditLimit: 'creditLimit',
  paymentAccountId: 'paymentAccountId',
  categories: 'lines',
  billNumber: 'billNo',
  vendorId: 'vendorId',
  name: 'name',
  code: 'code',
  parentAccountId: 'parentId',
  detailType: 'detailType',
  estimateNumber: 'invoiceNo',
  estimateDate: 'invoiceDate',
  expirationDate: 'dueDate',
  transactionNo: 'number',
  lines: 'lines',
  tripDate: 'tripDate',
  vehicleId: 'vehicleId',
  miles: 'miles',
  effectiveFrom: 'effectiveFrom',
  ratePerMile: 'ratePerMile',
  firstName: 'firstName',
  lastName: 'lastName',
  password: 'password',
  currentPassword: 'currentPassword',
  newPassword: 'newPassword',
  roleId: 'roleId',
  roleName: 'roleName',
};

interface ServiceErrorItem {
  type?: string;
  message?: string | null;
  payload?: unknown;
}
interface ValidationItem {
  property?: string;
  constraints?: Record<string, string>;
  children?: ValidationItem[];
}

const humanise = (code: string) =>
  code.charAt(0) + code.slice(1).toLowerCase().replace(/_/g, ' ').replace(/\.$/, '') + '.';

function flattenValidation(items: ValidationItem[], prefix = ''): { property: string; text: string }[] {
  return items.flatMap((i) => {
    const property = prefix ? `${prefix}.${i.property ?? ''}` : (i.property ?? '');
    const own = Object.values(i.constraints ?? {}).map((text) => ({ property, text }));
    return [...own, ...flattenValidation(i.children ?? [], property)];
  });
}

const pick = (p: Record<string, unknown>, camel: string, snake: string): unknown => p[camel] ?? p[snake];
const codeList = (v: unknown): string[] =>
  Array.isArray(v)
    ? v.filter((x): x is string => typeof x === 'string' && Boolean(x)).map((x) => x.toUpperCase())
    : [];
const orList = (codes: string[]) =>
  codes.length <= 1 ? (codes[0] ?? '') : `${codes.slice(0, -1).join(', ')} or ${codes[codes.length - 1]}`;

/**
 * fx-3b: a sharper message from an error's payload, in our words, or null to use the plain one. CURRENCY_MISMATCH
 * `{ field, currency_code, allowed }` (documents vs an account), EXCHANGE_RATE_REQUIRED `{ currency_code, date }`,
 * FOREIGN_CURRENCY_NOT_SUPPORTED `{ currency_code, from_currency_code }` (a transfer between two foreign currencies).
 */
export function payloadMessage(code: string, payload: unknown): string | null {
  if (!payload || typeof payload !== 'object') return null;
  const p = payload as Record<string, unknown>;
  const ccy = String(pick(p, 'currencyCode', 'currency_code') ?? '').toUpperCase();
  if (code === 'CURRENCY_MISMATCH') {
    const allowed = codeList(p.allowed);
    if (!ccy || !allowed.length) return null;
    const field = String(p.field ?? '');
    if (field === 'entries' || field === 'items')
      return `This includes a ${ccy} ${field === 'items' ? 'payment' : 'document'}; only ${orList(allowed)} ones can go on this transaction.`;
    return `That account is in ${ccy}. Choose an account in ${orList(allowed)}.`;
  }
  if (code === 'EXCHANGE_RATE_REQUIRED') {
    const date = String(p.date ?? '');
    if (!ccy) return null;
    return `There is no stored ${ccy} rate${date ? ` on or before ${date}` : ''}. Enter the exchange rate.`;
  }
  if (code === 'FOREIGN_CURRENCY_NOT_SUPPORTED') {
    const from = String(pick(p, 'fromCurrencyCode', 'from_currency_code') ?? '').toUpperCase();
    if (from && ccy && from !== ccy)
      return `Money can’t move between two other currencies (${from} and ${ccy}) yet. Use a home-currency account for one side.`;
    return null;
  }
  return null;
}

export const TOO_MANY_ATTEMPTS = 'Too many attempts. Wait a minute and try again.';

export function parseApiError(status: number, body: unknown): ApiError {
  const b = (body ?? {}) as { errors?: ServiceErrorItem[]; message?: unknown };
  const fieldErrors: FieldErrors = {};
  // The throttler answers `{ statusCode: 429, message: 'ThrottlerException: ...' }`; say it in our words.
  // A 429 that carries service errors (the system test mail limit) keeps its code.
  if (status === 429 && !(Array.isArray(b.errors) && b.errors.length))
    return new ApiError(TOO_MANY_ATTEMPTS, status);

  if (Array.isArray(b.errors) && b.errors.length) {
    const codes = b.errors.map((e) => e.type ?? '').filter(Boolean);
    const messages = b.errors.map((e) => {
      const known = e.type ? KNOWN[e.type] : undefined;
      const text =
        (e.type ? payloadMessage(e.type, e.payload) : null) ??
        known?.message ??
        e.message ??
        (e.type ? humanise(e.type) : 'Something went wrong.');
      if (known?.field && !fieldErrors[known.field]) fieldErrors[known.field] = text;
      return text;
    });
    const payloads: Record<string, unknown> = {};
    for (const e of b.errors) if (e.type && e.payload !== undefined) payloads[e.type] = e.payload;
    return new ApiError(messages.join(' '), status, codes, fieldErrors, payloads);
  }

  if (Array.isArray(b.message)) {
    const flat = b.message.every((m) => typeof m === 'string')
      ? (b.message as string[]).map((text) => ({ property: '', text }))
      : flattenValidation(b.message as ValidationItem[]);
    for (const { property, text } of flat) {
      const root = property.split('.')[0] ?? '';
      const field = PROPERTY_FIELD[root];
      if (field && !fieldErrors[field]) fieldErrors[field] = text;
    }
    const message = flat.length
      ? `Check these fields: ${flat.map((f) => f.text).join('; ')}.`
      : 'Check the form.';
    return new ApiError(message, status, [], fieldErrors);
  }

  if (typeof b.message === 'string' && b.message) return new ApiError(b.message, status);
  if (status === 403) return new ApiError('You don’t have permission to do that.', status);
  if (status >= 500) return new ApiError(`The server had a problem (HTTP ${status}). Try again.`, status);
  return new ApiError(`Request failed (HTTP ${status}).`, status);
}

/** Readable message for anything a mutation/query can throw. */
export function errorMessage(err: unknown): string {
  if (err instanceof ApiError) return err.message;
  if (err instanceof TypeError) return 'Can’t reach the server. Check your connection and try again.';
  if (err instanceof Error) return err.message;
  return 'Something went wrong.';
}
