import * as R from 'ramda';
import { first } from 'lodash';
import { ImportFileDataValidator } from './ImportFileDataValidator';
import { Knex } from 'knex';
import {
  ImportInsertError,
  ImportOperError,
  ImportOperSuccess,
  ImportableContext,
} from './interfaces';
import { getUniqueImportableValue, trimObject } from './_utils';
import { ResourceService } from '../Resource/ResourceService';
import { Injectable } from '@nestjs/common';
import { ServiceError } from '../Items/ServiceError';
import { ImportModelShape } from './models/Import';
import { ImportableRegistry } from './ImportableRegistry';
import { isTransactionLostError } from '../ob/LostTransaction/lostTransaction';
import { getRowErrors } from '../ob/common/importRowErrors';
import {
  parentsFirst,
  resolveParentRow,
  setCreatedId,
} from '../ob/common/importParentRows';

// MySQL `ER_SP_DOES_NOT_EXIST`.
const SAVEPOINT_DOES_NOT_EXIST = 1305;

@Injectable()
export class ImportFileCommon {
  constructor(
    private readonly importFileValidator: ImportFileDataValidator,
    private readonly resource: ResourceService,
    private readonly importableRegistry: ImportableRegistry,
  ) {}

  /**
   * Imports the given parsed data to the resource storage through registered importable service.
   * @param {string} resourceName - Resource name.
   * @param {Record<string, any>} parsedData - Parsed data.
   * @param {Knex.Transaction} trx - Knex transaction.
   * @returns {Promise<[ImportOperSuccess[], ImportOperError[]]>}
   */
  public async import(
    importFile: ImportModelShape,
    parsedData: Record<string, any>[],
    trx?: Knex.Transaction,
  ): Promise<[ImportOperSuccess[], ImportOperError[]]> {
    const resourceFields = await this.resource.getResourceFields2(
      importFile.resource,
    );
    const importable = await this.importableRegistry.getImportable(
      importFile.resource,
    );

    const success: ImportOperSuccess[] = [];
    const failed: ImportOperError[] = [];
    let transactionLost: Error | null = null;

    // Every row runs in its own savepoint, so a failed row leaves nothing behind
    // in the transaction that all the rows share.
    const importRow = async (rowDTO) => {
      if (!trx) return importable.importable(rowDTO);

      // Knex ignores error 1305 of its own savepoints, so a savepoint around
      // the row tells whether the transaction is still there after the row.
      await trx.raw('SAVEPOINT import_row');
      try {
        return await trx.transaction(async (rowTrx) =>
          importable.importable(rowDTO, rowTrx),
        );
      } finally {
        await trx.raw('RELEASE SAVEPOINT import_row');
      }
    };

    const importAsync = async (objectDTO, index: number): Promise<void> => {
      const context: ImportableContext = {
        rowIndex: index,
        import: importFile,
      };
      // The parent of the row may be a row that was imported before it.
      resolveParentRow(objectDTO);
      const transformedDTO = importable.transform(objectDTO, context);
      const rowNumber = index + 1;
      const uniqueValue = getUniqueImportableValue(resourceFields, objectDTO);
      const errorContext = {
        rowNumber,
        uniqueValue,
      };
      // Errors found while reading the row: a name that matches nothing.
      const rowErrors = getRowErrors(objectDTO);
      if (rowErrors.length > 0) {
        const error = rowErrors.map((er) => ({ ...er, ...errorContext }));
        failed.push({ index, error });
        return;
      }
      try {
        // Validate the DTO object before passing it to the service layer.
        await this.importFileValidator.validateData(
          resourceFields,
          transformedDTO,
        );
        try {
          // Run the importable function and listen to the errors.
          const data = await importRow(transformedDTO);
          success.push({ index, data });
          setCreatedId(objectDTO, data);
        } catch (err) {
          // The database dropped the whole transaction (a deadlock or a lost
          // connection does), and with it the rows that were already imported.
          if (
            trx &&
            (err?.errno === SAVEPOINT_DOES_NOT_EXIST ||
              isTransactionLostError(err))
          ) {
            transactionLost = err;
            return;
          }
          if (err instanceof ServiceError) {
            const error: ImportInsertError[] = [
              {
                errorCode: 'ServiceError',
                errorMessage: err.message || err.errorType,
                ...errorContext,
              },
            ];
            failed.push({ index, error });
          } else {
            const error: ImportInsertError[] = [
              {
                errorCode: 'UnknownError',
                errorMessage: 'Unknown error occurred',
                ...errorContext,
              },
            ];
            failed.push({ index, error });
          }
        }
      } catch (errors) {
        const error = errors.map((er) => ({ ...er, ...errorContext }));
        failed.push({ index, error });
      }
    };
    // One row at a time: savepoints of one transaction can not overlap.
    for (const [index, objectDTO] of parentsFirst(parsedData)) {
      await importAsync(objectDTO, index);
      if (transactionLost) throw transactionLost;
    }

    // Report the errors in the order of the file.
    failed.sort((a, b) => a.index - b.index);

    return [success, failed];
  }

  /**
   *
   * @param {string} resourceName
   * @param {Record<string, any>} params
   */
  public async validateParamsSchema(
    resourceName: string,
    params: Record<string, any>,
  ) {
    const importable =
      await this.importableRegistry.getImportable(resourceName);
    const yupSchema = importable.paramsValidationSchema();

    try {
      await yupSchema.validate(params, { abortEarly: false });
    } catch (validationError) {
      const errors = validationError.inner.map((error) => ({
        errorCode: 'ParamsValidationError',
        errorMessage: error.errors,
      }));
      throw errors;
    }
  }

  /**
   *
   * @param {string} resourceName
   * @param {Record<string, any>} params
   */
  public async validateParams(
    resourceName: string,
    params: Record<string, any>,
  ) {
    const importable =
      await this.importableRegistry.getImportable(resourceName);

    await importable.validateParams(params);
  }

  /**
   *
   * @param {string} resourceName
   * @param {Record<string, any>} params
   * @returns
   */
  public async transformParams(
    resourceName: string,
    params: Record<string, any>,
  ) {
    const importable =
      await this.importableRegistry.getImportable(resourceName);

    return importable.transformParams(params);
  }

  /**
   * Retrieves the sheet columns from the given sheet data.
   * @param {unknown[]} json
   * @returns {string[]}
   */
  public parseSheetColumns(json: unknown[]): string[] {
    return R.compose(Object.keys, trimObject, first)(json);
  }
}
