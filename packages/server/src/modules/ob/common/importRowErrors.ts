import { groupBy, uniq } from 'lodash';
import { ImportMappingAttr } from '@/modules/Import/interfaces';

/**
 * Errors found while the rows of an import file are read. They travel with the
 * parsed row under a symbol, so they never reach the services as data.
 */
export const IMPORT_ROW_ERRORS = Symbol('importRowErrors');

export interface ImportRowError {
  errorCode: string;
  errorMessage: string;
}

type Row = Record<string | symbol, any>;

/** A name in the file that matches no record, or more than one. */
export class ImportMatchError extends Error {
  constructor(
    public readonly value: string,
    public readonly ambiguous: boolean,
  ) {
    super(
      ambiguous
        ? `"${value}" matches more than one record.`
        : `nothing matches "${value}".`,
    );
  }
}

/** The sheet column mapped to the given field key (`key` or `group.key`). */
export const mappedColumn = (
  mapping: ImportMappingAttr[],
  key: string,
): string =>
  mapping.find((m) => (m.group ? `${m.group}.${m.to}` : m.to) === key)?.from ??
  key;

export const getRowErrors = (row: Row): ImportRowError[] =>
  row[IMPORT_ROW_ERRORS] ?? [];

export const addRowErrors = (row: Row, errors: ImportRowError[]): void => {
  if (errors.length > 0) {
    row[IMPORT_ROW_ERRORS] = [...getRowErrors(row), ...errors];
  }
};

/**
 * Refuses the documents that share a number: after the grouping of the rows
 * they belong to different vendors or customers, and the number has to be
 * unique. All of them are refused, the file does not tell which one is right.
 */
export const addNumberClashErrors = (
  documents: Row[],
  numberKey: string,
  partyKey: string,
  mapping: ImportMappingAttr[],
): void => {
  const byNumber: Record<string, Row[]> = groupBy(
    documents.filter((doc) => doc[numberKey]),
    (doc) => String(doc[numberKey]).toLowerCase(),
  );
  Object.values(byNumber)
    .filter((docs) => uniq(docs.map((doc) => doc[partyKey])).length > 1)
    .flat()
    .forEach((doc) =>
      addRowErrors(doc, [
        {
          errorCode: 'ValidationError',
          errorMessage: `Column "${mappedColumn(mapping, numberKey)}": "${doc[numberKey]}" is used for more than one ${partyKey.replace(/Id$/, '')} in this file.`,
        },
      ]),
    );
};
