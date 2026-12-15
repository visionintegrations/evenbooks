import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApiError } from '@/lib/api/errors';
import { QboImportError } from '@/data/engine/qboImport';
import { stepFor } from './import-logic';
import {
  FILE_MESSAGES,
  FORBIDDEN_ERROR,
  GENERIC_ERROR,
  ROW_MESSAGES,
  fileErrorText,
  rowErrorText,
} from './messages';

const engineError = (code: string, payload: unknown = null, status = 400, message = 'engine text') =>
  new QboImportError(new ApiError(message, status, [code]), code, payload);

describe('fileErrorText', () => {
  it('has our message for every file-level code', () => {
    for (const code of Object.keys(FILE_MESSAGES)) {
      if (code === 'IMPORT_COLUMNS_MISSING') continue;
      expect(fileErrorText(engineError(code))).toBe(FILE_MESSAGES[code as keyof typeof FILE_MESSAGES]);
    }
  });

  it('words IMPORT_FILE_TOO_LARGE by limit', () => {
    expect(fileErrorText(engineError('IMPORT_FILE_TOO_LARGE', { limit: 'bytes' }))).toMatch(
      /larger than 10 MB/,
    );
    expect(fileErrorText(engineError('IMPORT_FILE_TOO_LARGE', { limit: 'uncompressed' }))).toMatch(
      /past 100 MB/,
    );
    expect(fileErrorText(engineError('IMPORT_FILE_TOO_LARGE', { limit: 'rows' }))).toMatch(
      /more than 50,000 rows; split/,
    );
    expect(fileErrorText(engineError('IMPORT_FILE_TOO_LARGE', { limit: 'columns' }))).toMatch(
      /more than 200 columns/,
    );
    expect(fileErrorText(engineError('IMPORT_FILE_TOO_LARGE', {}))).toBe(FILE_MESSAGES.IMPORT_FILE_TOO_LARGE);
  });

  it('names the missing columns and the export to use', () => {
    const err = engineError('IMPORT_COLUMNS_MISSING', { missing: ['openBalance'], columns: {} });
    expect(fileErrorText(err, stepFor('invoices'))).toBe(
      'This file has no Open balance column. Check you exported the Open Invoices report.',
    );
  });

  it('maps 403 to the role message and falls back to the engine message, then a generic line', () => {
    expect(fileErrorText(engineError('', null, 403))).toBe(FORBIDDEN_ERROR);
    expect(fileErrorText(engineError('SOMETHING_NEW', null, 400, 'Engine says no.'))).toBe('Engine says no.');
    expect(fileErrorText('boom')).toBe(GENERIC_ERROR);
  });
});

describe('rowErrorText', () => {
  it('uses our words, adds the column, and pulls names from the engine message', () => {
    expect(rowErrorText({ code: 'NAME_REQUIRED', message: 'Display name is required.' })).toBe(
      'Name is empty',
    );
    expect(rowErrorText({ code: 'DATE_INVALID', message: 'x', field: 'date' }, () => 'Date')).toBe(
      "Date: Date isn't valid",
    );
    expect(
      rowErrorText({ code: 'PARENT_NOT_FOUND', message: 'Parent account "Assets:Bank" was not found.' }),
    ).toBe("Parent “Assets:Bank” isn't in Evenbooks or earlier in the file");
    expect(rowErrorText({ code: 'IMPORT_ROW_FAILED', message: 'Deadlock.' })).toBe(
      "Couldn't be saved: Deadlock.",
    );
    expect(rowErrorText({ code: 'NEW_CODE', message: 'Engine words.' })).toBe('Engine words.');
  });

  it('covers every error code the engine import module throws', () => {
    const root = join(__dirname, '../../../../server/src/modules/ob/Migration');
    const files = [
      ...readdirSync(join(root, 'qbo'))
        .filter((f) => f.endsWith('.ts') && !f.endsWith('.spec.ts'))
        .map((f) => join(root, 'qbo', f)),
      join(root, 'QboImport.service.ts'),
      join(root, 'QboTxnImport.service.ts'),
      join(root, 'QboListImport.service.ts'),
      join(root, 'Migration.controller.ts'),
    ];
    const codes = new Set<string>();
    for (const f of files) {
      for (const m of readFileSync(f, 'utf8').matchAll(/'([A-Z][A-Z_]{3,})'/g)) codes.add(m[1]!);
    }
    // Not user-facing: Node/MySQL error codes the engine matches on, and bounded-reader reasons it maps.
    const internal = new Set([
      'ERR_BUFFER_TOO_LARGE',
      'ER_DUP_ENTRY',
      'TOO_MANY_ROWS',
      'TOO_MANY_COLUMNS',
      'FORMAT_UNKNOWN',
    ]);
    const missing = [...codes].filter(
      (c) => !internal.has(c) && !(c in ROW_MESSAGES) && !(c in FILE_MESSAGES),
    );
    expect(codes.size).toBeGreaterThan(30);
    expect(missing).toEqual([]);
  });
});
