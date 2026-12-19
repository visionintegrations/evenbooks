import * as Yup from 'yup';
import * as moment from 'moment';
import * as R from 'ramda';
import * as XLSX from 'xlsx';
import { Knex } from 'knex';
import * as fs from 'fs/promises';
import * as path from 'path';
import {
  defaultTo,
  upperFirst,
  camelCase,
  first,
  isUndefined,
  pickBy,
  isEmpty,
  castArray,
  get,
  head,
  split,
  last,
  findLast,
  isNil,
} from 'lodash';
import * as pluralize from 'pluralize';
import { ResourceMetaFieldsMap } from './interfaces';
import { multiNumberParse } from '@/utils/multi-number-parse';
import { ServiceError } from '../Items/ServiceError';
import { IModelMetaField, IModelMetaField2 } from '@/interfaces/Model';
import {
  addRowErrors,
  getRowErrors,
  ImportCellError,
  ImportMatchError,
  partyName,
} from '../ob/common/importRowErrors';

export const ERRORS = {
  RESOURCE_NOT_IMPORTABLE: 'RESOURCE_NOT_IMPORTABLE',
  INVALID_MAP_ATTRS: 'INVALID_MAP_ATTRS',
  DUPLICATED_FROM_MAP_ATTR: 'DUPLICATED_FROM_MAP_ATTR',
  DUPLICATED_TO_MAP_ATTR: 'DUPLICATED_TO_MAP_ATTR',
  IMPORT_FILE_NOT_MAPPED: 'IMPORT_FILE_NOT_MAPPED',
  INVALID_MAP_DATE_FORMAT: 'INVALID_MAP_DATE_FORMAT',
  MAP_DATE_FORMAT_NOT_DEFINED: 'MAP_DATE_FORMAT_NOT_DEFINED',
  IMPORTED_SHEET_EMPTY: 'IMPORTED_SHEET_EMPTY',
};

/**
 * Trimms the imported object string values before parsing.
 * @param {Record<string, string | number>} obj
 * @returns {<Record<string, string | number>}
 */
export function trimObject(obj: Record<string, string | number>) {
  return Object.entries(obj).reduce((acc, [key, value]) => {
    // Trim the key
    const trimmedKey = key.trim();

    // Trim the value if it's a string, otherwise leave it as is
    const trimmedValue = typeof value === 'string' ? value.trim() : value;

    // Assign the trimmed key and value to the accumulator object
    return { ...acc, [trimmedKey]: trimmedValue };
  }, {});
}

/**
 * Generates the Yup validation schema based on the given resource fields.
 * @param {ResourceMetaFieldsMap} fields
 * @returns {Yup}
 */
export const convertFieldsToYupValidation = (fields: ResourceMetaFieldsMap) => {
  const yupSchema = {};

  Object.keys(fields).forEach((fieldName: string) => {
    const field = fields[fieldName] as IModelMetaField;
    let fieldSchema;
    fieldSchema = Yup.string().label(field.name);

    if (field.fieldType === 'text') {
      if (!isUndefined(field.minLength)) {
        fieldSchema = fieldSchema.min(
          field.minLength,
          `Minimum length is ${field.minLength} characters`,
        );
      }
      if (!isUndefined(field.maxLength)) {
        fieldSchema = fieldSchema.max(
          field.maxLength,
          `Maximum length is ${field.maxLength} characters`,
        );
      }
    } else if (field.fieldType === 'number') {
      fieldSchema = Yup.number().label(field.name);

      if (!isUndefined(field.max)) {
        fieldSchema = fieldSchema.max(field.max);
      }
      if (!isUndefined(field.min)) {
        fieldSchema = fieldSchema.min(field.min);
      }
    } else if (field.fieldType === 'boolean') {
      fieldSchema = Yup.boolean().label(field.name);
    } else if (field.fieldType === 'enumeration') {
      const options = field.options.reduce((acc, option) => {
        acc[option.key] = option.label;
        return acc;
      }, {});
      fieldSchema = Yup.string().oneOf(Object.keys(options)).label(field.name);
      // Validate date field type.
    } else if (field.fieldType === 'date') {
      fieldSchema = fieldSchema.test(
        'date validation',
        'Invalid date or format. The string should be a valid YYYY-MM-DD format.',
        (val) => {
          if (!val) {
            return true;
          }
          return moment(val, 'YYYY-MM-DD', true).isValid();
        },
      );
    } else if (field.fieldType === 'url') {
      fieldSchema = fieldSchema.url();
    } else if (field.fieldType === 'collection') {
      // @ts-expect-error
      const nestedFieldShema = convertFieldsToYupValidation(field.fields);
      fieldSchema = Yup.array().label(field.name);

      if (!isUndefined(field.collectionMaxLength)) {
        fieldSchema = fieldSchema.max(field.collectionMaxLength);
      }
      if (!isUndefined(field.collectionMinLength)) {
        fieldSchema = fieldSchema.min(field.collectionMinLength);
      }
      fieldSchema = fieldSchema.of(nestedFieldShema);
    }
    if (field.required) {
      fieldSchema = fieldSchema.required();
    }
    const _fieldName = parseFieldName(fieldName, field);

    yupSchema[_fieldName] = fieldSchema;
  });
  return Yup.object().shape(yupSchema);
};

const parseFieldName = (fieldName: string, field: IModelMetaField) => {
  let _key = fieldName;

  if (field.dataTransferObjectKey) {
    _key = field.dataTransferObjectKey;
  }
  return _key;
};

/**
 * Retrieves the unmapped sheet columns.
 * @param columns
 * @param mapping
 * @returns
 */
export const getUnmappedSheetColumns = (columns, mapping) => {
  return columns.filter(
    (column) => !mapping.some((map) => map.from === column),
  );
};

export const sanitizeResourceName = (resourceName: string) => {
  return upperFirst(camelCase(pluralize(resourceName, 1)));
};

export const getSheetColumns = (sheetData: unknown[]) => {
  return Object.keys(first(sheetData));
};

/**
 * Retrieves the unique value from the given imported object DTO based on the
 * configured unique resource field.
 * @param {{ [key: string]: IModelMetaField }} importableFields -
 * @param {<Record<string, any>}
 * @returns {string}
 */
export const getUniqueImportableValue = (
  importableFields: { [key: string]: IModelMetaField2 },
  objectDTO: Record<string, any>,
) => {
  const uniqueImportableValue = pickBy(
    importableFields,
    (field) => field.unique,
  );
  const uniqueImportableKeys = Object.keys(uniqueImportableValue);
  const uniqueImportableKey = first(uniqueImportableKeys);

  return defaultTo(objectDTO[uniqueImportableKey], '');
};

/**
 * Throws service error the given sheet is empty.
 * @param {Array<any>} sheetData
 */
export const validateSheetEmpty = (sheetData: Array<any>) => {
  if (isEmpty(sheetData)) {
    throw new ServiceError(ERRORS.IMPORTED_SHEET_EMPTY);
  }
};

const booleanValuesRepresentingTrue: string[] = ['true', 'yes', 'y', 't', '1'];
const booleanValuesRepresentingFalse: string[] = ['false', 'no', 'n', 'f', '0'];

/**
 * Parses the given string value to boolean.
 * @param {string} value
 * @returns {string|null}
 */
export const parseBoolean = (value: string): boolean | null => {
  const normalizeValue = (value: string): string =>
    value.toString().trim().toLowerCase();

  const normalizedValue = normalizeValue(value);
  const valuesRepresentingTrue =
    booleanValuesRepresentingTrue.map(normalizeValue);
  const valueRepresentingFalse =
    booleanValuesRepresentingFalse.map(normalizeValue);

  if (valuesRepresentingTrue.includes(normalizedValue)) {
    return true;
  } else if (valueRepresentingFalse.includes(normalizedValue)) {
    return false;
  }
  return null;
};

/**
 * Parses the given Excel date serial number to the `YYYY-MM-DD` format.
 * Non-numeric values (e.g. CSV/text dates) are returned as is.
 * @param {any} value
 * @param {boolean} date1904 - Whether the workbook uses the 1904 date system.
 * @returns {any}
 */
export const parseDate = (value: any, date1904 = false): any => {
  if (typeof value !== 'number') {
    return value;
  }
  // SSF returns an empty string for invalid serial numbers, in that case the
  // original value is kept so the validation can reject it.
  return XLSX.SSF.format('yyyy-mm-dd', value, { date1904 }) || value;
};

export const transformInputToGroupedFields = (input) => {
  const output = [];

  // Group for non-nested fields
  const mainGroup = {
    groupLabel: '',
    groupKey: '',
    fields: [],
  };
  input.forEach((item) => {
    if (!item.fields) {
      // If the item does not have nested fields, add it to the main group
      mainGroup.fields.push(item);
    } else {
      // If the item has nested fields, create a new group for these fields
      output.push({
        groupLabel: item.name,
        groupKey: item.key,
        fields: item.fields,
      });
    }
  });
  // Add the main group to the output if it contains any fields
  if (mainGroup.fields.length > 0) {
    output.unshift(mainGroup); // Add the main group at the beginning
  }
  return output;
};

export const getResourceColumns = (resourceColumns: {
  [key: string]: IModelMetaField2;
}) => {
  const mapColumn =
    (group: string) =>
    ([fieldKey, { name, importHint, required, order, ...field }]: [
      string,
      IModelMetaField2,
    ]) => {
      const extra: Record<string, any> = {};
      const key = fieldKey;

      if (group) {
        extra.group = group;
      }
      if (field.fieldType === 'collection') {
        extra.fields = mapColumns(field.fields, key);
      }
      return {
        key,
        name,
        required,
        hint: importHint,
        order,
        ...extra,
      };
    };
  const sortColumn = (a, b) =>
    a.order && b.order ? a.order - b.order : a.order ? -1 : b.order ? 1 : 0;

  const mapColumns = (columns, parentKey = '') =>
    Object.entries(columns).map(mapColumn(parentKey)).sort(sortColumn);

  return R.compose(transformInputToGroupedFields, mapColumns)(resourceColumns);
};

export type ModelResolver = (modelName: string) => any;

// Prases the given object value based on the field key type. `row` has the
// values of the row that are parsed already.
export const valueParser =
  (
    fields: ResourceMetaFieldsMap,
    modelResolver: ModelResolver,
    trx?: Knex.Transaction,
    date1904 = false,
  ) =>
  async (
    value: any,
    key: string,
    group = '',
    row: Record<string, any> = {},
  ) => {
    let _value = value;

    const fieldKey = key.includes('.') ? key.split('.')[0] : key;
    const field = group ? fields[group]?.fields[fieldKey] : fields[fieldKey];

    // Parses the boolean value.
    if (field.fieldType === 'boolean') {
      const text = String(value ?? '').trim();
      if (!text) return undefined;

      _value = parseBoolean(text);
      if (_value === null) {
        throw new ImportCellError(`"${text}" is not yes or no.`);
      }

      // Parses the enumeration value.
    } else if (field.fieldType === 'enumeration') {
      const options = get(field, 'options', []);
      const text = String(value ?? '').trim();
      if (!text) return undefined;

      const lowered = text.toLowerCase();
      // Matches the localized label first, then the raw key (what an export
      // writes for enumerations without a formatted accessor).
      const option =
        options.find((option) => option.label?.toLowerCase() === lowered) ??
        options.find((option) => option.key?.toLowerCase() === lowered);
      if (!option) {
        throw new ImportCellError(`"${text}" is not one of the choices.`);
      }
      _value = option.key;
      // Parses the numeric value.
    } else if (field.fieldType === 'number') {
      _value = multiNumberParse(value);
      // Parses the date value (Excel date cells are serial numbers).
    } else if (field.fieldType === 'date') {
      _value = parseDate(value, date1904);
      // Parses the relation value.
    } else if (field.fieldType === 'relation') {
      const RelationModel = modelResolver(field.relationModel);

      if (!RelationModel) {
        throw new Error(`The relation model of ${key} field is not exist.`);
      }
      // A blank cell is not a name; it never matches a record with a blank code.
      const name = String(value ?? '').trim();
      if (!name) return undefined;

      // The bill or invoice of a payment belongs to the vendor or customer of
      // the row. Without one the row is refused for that already.
      const partyKey = field.relationImportParty;
      if (partyKey && isNil(row[partyKey])) return undefined;

      const relationQuery = RelationModel.query(trx);
      if (partyKey) relationQuery.where(partyKey, row[partyKey]);

      const relationKeys = castArray(field?.relationImportMatch);

      // One raw condition: a nested `where` callback would apply the own scope of
      // the vendor and customer models inside the OR, and match all of them.
      relationQuery.whereRaw(
        `(${relationKeys.map(() => 'LOWER(TRIM(??)) = LOWER(?)').join(' OR ')})`,
        relationKeys.flatMap((relationKey: string) => [relationKey, name]),
      );
      // The tenant collation also equates accents (u and ü); the candidates
      // are narrowed here: the exact spelling wins, a difference in letter case
      // alone still matches, and an accent-only match is refused.
      const candidates = await relationQuery.limit(50);
      const sameOf = (fold: (text: string) => string) =>
        candidates.filter((candidate) =>
          relationKeys.some(
            (relationKey: string) =>
              fold(String(candidate[relationKey] ?? '').trim()) === fold(name),
          ),
        );
      let matches = sameOf((text) => text);
      if (!matches.length) matches = sameOf((text) => text.toLowerCase());
      if (matches.length !== 1) {
        throw new ImportMatchError(
          name,
          matches.length > 1,
          partyKey && partyName(partyKey),
        );
      }
      _value = matches[0].id;
    } else if (field.fieldType === 'collection') {
      const ObjectFieldKey = key.includes('.') ? key.split('.')[1] : key;
      const _valueParser = valueParser(fields, modelResolver, trx, date1904);
      _value = await _valueParser(value, ObjectFieldKey, fieldKey, row);
    }
    return _value;
  };

/**
 * Parses the field key and detarmines the key path.
 * @param {{ [key: string]: IModelMetaField2 }} fields
 * @param {string} key - Mapped key path. formats: `group.key` or `key`.
 * @returns {string}
 */
export const parseKey =
  (fields: { [key: string]: IModelMetaField2 }) =>
  (key: string): string => {
    const fieldKey = getFieldKey(key);
    const field = fields[fieldKey];
    let _key = key;

    if (field.fieldType === 'collection') {
      if (field.collectionOf === 'object') {
        const nestedFieldKey = last(key.split('.'));
        _key = `${fieldKey}[0].${nestedFieldKey}`;
      } else if (
        field.collectionOf === 'string' ||
        field.collectionOf ||
        'numberic'
      ) {
        _key = `${fieldKey}`;
      }
    }
    return _key;
  };

/**
 * Retrieves the field root key, for instance: I -> entries.itemId O -> entries.
 * @param {string} input
 * @returns {string}
 */
export const getFieldKey = (input: string) => {
  const keys = split(input, '.');
  const firstKey = head(keys).split('[')[0]; // Split by "[" in case of array notation
  return firstKey;
};

/**
{ * Aggregates the input array of objects based on a comparator attribute and groups the entries.
 * This function is useful for combining multiple entries into a single entry based on a specific attribute,
 * while aggregating other attributes into an array.}
 *
 * @param {Array} input - The array of objects to be aggregated.
 * @param {string} comparatorAttr - The attribute of the objects used for comparison to aggregate.
 * @param {string} groupOn - The attribute of the objects where the grouped entries will be pushed.
 * @param {string} partyAttr - The vendor or customer attribute. Rows of different parties are not
 * merged; a row with a blank party belongs to the last object with the same comparator attribute.
 * @returns {Array} - The aggregated array of objects.
 *
 * @example
 * // Example input:
 * const input = [
 *   { id: 1, name: 'John', entries: ['entry1'] },
 *   { id: 2, name: 'Jane', entries: ['entry2'] },
 *   { id: 1, name: 'John', entries: ['entry3'] },
 * ];
 * const comparatorAttr = 'id';
 * const groupOn = 'entries';
 *
 * // Example output:
 * const output = [
 *   { id: 1, name: 'John', entries: ['entry1', 'entry3'] },
 *   { id: 2, name: 'Jane', entries: ['entry2'] },
 * ];
 */
/**
 * A numeric cell and the same number typed as text are one document number.
 * Case is ignored like the number clash check does.
 */
const normalizeDocumentNumber = (value: unknown): string =>
  String(value ?? '')
    .trim()
    .toLowerCase();

export function aggregate(
  input: Array<any>,
  comparatorAttr: string,
  groupOn: string,
  partyAttr?: string,
): Array<Record<string, any>> {
  return input.reduce((acc, curr) => {
    // Skip aggregation if the current item doesn't have the comparator attribute
    if (isNil(curr[comparatorAttr]) || curr[comparatorAttr] === '') {
      acc.push({ ...curr });
      return acc;
    }
    const existingEntry = findLast(
      acc,
      (entry) =>
        normalizeDocumentNumber(entry[comparatorAttr]) ===
          normalizeDocumentNumber(curr[comparatorAttr]) &&
        (!partyAttr ||
          isNil(entry[partyAttr]) ||
          isNil(curr[partyAttr]) ||
          entry[partyAttr] === curr[partyAttr]),
    );

    if (existingEntry) {
      existingEntry[groupOn].push(...curr[groupOn]);
      addRowErrors(existingEntry, getRowErrors(curr));
    } else {
      acc.push({ ...curr });
    }
    return acc;
  }, []);
}

/**
 * Sanitizes the data in the imported sheet by trimming object keys.
 * @param json - The JSON data representing the imported sheet.
 * @returns {string[][]} - The sanitized data with trimmed object keys.
 */
export const sanitizeSheetData = (json) => {
  return R.compose(R.map(trimObject))(json);
};

/**
 * Returns the path to map a value to based on the 'to' and 'group' parameters.
 * @param {string} to - The target key to map the value to.
 * @param {string} group - The group key to nest the target key under.
 * @returns {string} - The path to map the value to.
 */
export const getMapToPath = (to: string, group = '') =>
  group ? `${group}.${to}` : to;

export const getImportsStoragePath = () => {
  return path.join(global.__static_dirname, `/imports`);
};

/**
 * Deletes the imported file from the storage and database.
 * @param {string} filename
 */
export const deleteImportFile = async (filename: string) => {
  const filePath = getImportsStoragePath();

  // Deletes the imported file.
  await fs.unlink(`${filePath}/${filename}`).catch((error) => {
    // Ignore the error if the file does not exist.
    if (error.code !== 'ENOENT') {
      throw error;
    }
  });
};

/**
 * Reads the import file.
 * @param {string} filename
 * @returns {Promise<Buffer>}
 */
export const readImportFile = (filename: string) => {
  const filePath = getImportsStoragePath();

  return fs.readFile(`${filePath}/${filename}`);
};
