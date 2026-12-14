/** Evenbooks M7.4a custom fields (design/m7-custom-fields.md): shapes shared by the page, the block and the sources. */

export type CustomFieldDataType = 'text' | 'number' | 'date' | 'dropdown';

export type CustomFieldEntityType =
  | 'Customer'
  | 'Vendor'
  | 'Item'
  | 'SaleInvoice'
  | 'SaleEstimate'
  | 'SaleReceipt'
  | 'CreditNote'
  | 'Bill'
  | 'Expense'
  | 'VendorCredit';

export interface CustomFieldTarget {
  entityType: CustomFieldEntityType;
  printOnForm: boolean;
}

export interface CustomField {
  id: number;
  name: string;
  dataType: CustomFieldDataType;
  options: string[];
  active: boolean;
  typeLocked: boolean;
  targets: CustomFieldTarget[];
}

export interface CustomFieldInput {
  name: string;
  dataType: CustomFieldDataType;
  options: string[];
  targets: CustomFieldTarget[];
}

/** One field as shown on a record, with its value (null when empty). */
export interface RecordField {
  fieldId: number;
  name: string;
  dataType: CustomFieldDataType;
  options: string[];
  readOnly: boolean;
  value: string | null;
}

export interface CustomFieldsSource {
  list(): Promise<CustomField[]>;
  create(input: CustomFieldInput): Promise<CustomField>;
  edit(id: number, input: Partial<CustomFieldInput>): Promise<CustomField>;
  setActive(id: number, active: boolean): Promise<CustomField>;
  getValues(entityType: CustomFieldEntityType, entityId: string): Promise<RecordField[]>;
  putValues(
    entityType: CustomFieldEntityType,
    entityId: string,
    values: { fieldId: number; value: string | null }[],
  ): Promise<RecordField[]>;
}
