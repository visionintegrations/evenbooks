import * as bluebird from 'bluebird';
import { castArray, isUndefined, pickBy, set, sortBy } from 'lodash';
import { Knex } from 'knex';
import { Injectable } from '@nestjs/common';
import { ImportMappingAttr, ResourceMetaFieldsMap } from './interfaces';
import {
  valueParser,
  parseKey,
  getFieldKey,
  aggregate,
  sanitizeSheetData,
  getMapToPath,
} from './_utils';
import { ResourceService } from '../Resource/ResourceService';
import { CurrencyParsingDTOs } from './_constants';
import {
  addNumberClashErrors,
  addRowErrors,
  ImportCellError,
  ImportMatchError,
  mappedColumn,
} from '../ob/common/importRowErrors';
import {
  linkParentRows,
  parentFieldKey,
  setParentName,
} from '../ob/common/importParentRows';
import { inheritParty } from '../ob/common/importPartyRows';

@Injectable()
export class ImportFileDataTransformer {
  constructor(private readonly resource: ResourceService) {}

  /**
   * Parses the given sheet data before passing to the service layer.
   * based on the mapped fields and the each field type.
   * @param {number} tenantId -
   * @param {}
   */
  public async parseSheetData(
    importFile: any,
    importableFields: ResourceMetaFieldsMap,
    data: Record<string, unknown>[],
    trx?: Knex.Transaction,
    date1904 = false,
  ): Promise<Record<string, any>[]> {
    // Sanitize the sheet data.
    const sanitizedData = sanitizeSheetData(data);

    // Map the sheet columns key with the given map.
    const sheetDTOs = this.mapSheetColumns(
      sanitizedData,
      importFile.mappingParsed,
    );
    const { importAggregateBy, importAggregateParty } =
      this.resource.getResourceMeta(importFile.resource);
    const mappedDTOs = importAggregateParty
      ? inheritParty(sheetDTOs, importAggregateBy, importAggregateParty)
      : sheetDTOs;
    const parentKey = parentFieldKey(importableFields, importFile.resource);
    // Parse the mapped sheet values.
    const parsedValues = await this.parseExcelValues(
      importableFields,
      mappedDTOs,
      trx,
      date1904,
      importFile.mappingParsed,
      parentKey,
      importAggregateParty,
    );
    // A parent that is not in the books may be another row of the file.
    if (parentKey) {
      const { relationImportMatch } = importableFields[parentKey] as any;
      linkParentRows(parsedValues, mappedDTOs, castArray(relationImportMatch));
    }
    const aggregateValues = this.aggregateParsedValues(
      importFile.resource,
      parsedValues,
      importFile.mappingParsed,
    );
    return aggregateValues;
  }

  /**
   * Aggregates parsed data based on resource metadata configuration.
   * @param {string} resourceName - The resource name.
   * @param {Record<string, any>} parsedData - The parsed data to aggregate.
   * @returns {Record<string, any>[]}
   */
  public aggregateParsedValues(
    resourceName: string,
    parsedData: Record<string, any>[],
    mapping: ImportMappingAttr[] = [],
  ): Record<string, any>[] {
    let _value = parsedData;
    const meta = this.resource.getResourceMeta(resourceName);

    if (meta.importAggregator === 'group') {
      _value = aggregate(
        _value,
        meta.importAggregateBy,
        meta.importAggregateOn,
        meta.importAggregateParty,
      );
      if (meta.importAggregateUnique) {
        addNumberClashErrors(
          _value,
          meta.importAggregateBy,
          meta.importAggregateParty,
          mapping,
        );
      }
    }
    return _value;
  }

  /**
   * Maps the columns of the imported data based on the provided mapping attributes.
   * @param {Record<string, any>[]} body - The array of data objects to map.
   * @param {ImportMappingAttr[]} map - The mapping attributes.
   * @returns {Record<string, any>[]} - The mapped data objects.
   */
  public mapSheetColumns(
    body: Record<string, any>[],
    map: ImportMappingAttr[],
  ): Record<string, any>[] {
    return body.map((item) => {
      const newItem = {};
      map
        .filter((mapping) => !isUndefined(item[mapping.from]))
        .forEach((mapping) => {
          const toPath = getMapToPath(mapping.to, mapping.group);
          newItem[toPath] = item[mapping.from];
        });
      return newItem;
    });
  }

  /**
   * Parses sheet values before passing to the service layer.
   * @param {ResourceMetaFieldsMap} fields -
   * @param {Record<string, any>} valueDTOS -
   * @param {ImportMappingAttr[]} mapping - Names the sheet columns in errors.
   * @param {string} parentKey - The field of the parent, which may be in the file.
   * @param {string} partyKey - The vendor or customer field, read before the others.
   * @returns {Record<string, any>}
   */
  public async parseExcelValues(
    fields: ResourceMetaFieldsMap,
    valueDTOs: Record<string, any>[],
    trx?: Knex.Transaction,
    date1904 = false,
    mapping: ImportMappingAttr[] = [],
    parentKey?: string,
    partyKey?: string,
  ): Promise<Record<string, any>[]> {
    // Create a model resolver function that uses ResourceService
    const modelResolver = (modelName: string) => {
      return this.resource.getResourceModel(modelName)();
    };
    const _valueParser = valueParser(fields, modelResolver, trx, date1904);
    const _keyParser = parseKey(fields);

    const parseAsync = async (valueDTO) => {
      // Clean up the undefined keys that not exist in resource fields.
      const _valueDTO = pickBy(
        valueDTO,
        (value, key) => !isUndefined(fields[getFieldKey(key)]),
      );
      // Keys of mapped values. key structure: `group.key` or `key`.
      const keys = sortBy(Object.keys(_valueDTO), (key) => key !== partyKey);

      // Map the object values.
      return bluebird.reduce(
        keys,
        async (acc, key) => {
          const parsedValue = await _valueParser(
            _valueDTO[key],
            key,
            '',
            acc,
          ).catch((error) => {
            if (!(error instanceof ImportCellError)) throw error;
            const column = mappedColumn(mapping, key);
            if (
              key === parentKey &&
              error instanceof ImportMatchError &&
              !error.ambiguous
            ) {
              setParentName(acc, key, column, error.value);
              return undefined;
            }
            addRowErrors(acc, [
              {
                errorCode: 'ValidationError',
                errorMessage: `Column "${column}": ${error.message}`,
              },
            ]);
            return undefined;
          });
          const parsedKey = await _keyParser(key);

          set(acc, parsedKey, parsedValue);
          return acc;
        },
        {},
      );
    };
    return bluebird.map(valueDTOs, parseAsync, {
      concurrency: CurrencyParsingDTOs,
    });
  }
}
