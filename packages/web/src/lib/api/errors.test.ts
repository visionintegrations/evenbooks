import { describe, expect, it } from 'vitest';
import { ApiError, parseApiError } from './errors';

describe('engine error parsing', () => {
  it('maps service error codes to a field and our own message', () => {
    const e = parseApiError(400, {
      errors: [{ statusCode: 400, type: 'INVOICE_NUMBER_NOT_UNIQUE', message: null }],
    });
    expect(e).toBeInstanceOf(ApiError);
    expect(e.codes).toEqual(['INVOICE_NUMBER_NOT_UNIQUE']);
    expect(e.fieldErrors).toEqual({ invoiceNo: 'This invoice number is already used.' });
  });

  it('humanises unknown codes', () => {
    expect(parseApiError(400, { errors: [{ type: 'SOMETHING_ODD' }] }).message).toBe('Something odd.');
  });

  it('reads class-validator errors, mapping DTO properties to form fields', () => {
    const e = parseApiError(400, {
      statusCode: 400,
      message: [
        { property: 'entries', constraints: { arrayMinSize: 'entries must contain at least 1 elements' } },
        { property: 'displayName', constraints: { isNotEmpty: 'display name should not be empty' } },
      ],
    });
    expect(e.fieldErrors).toEqual({
      lines: 'entries must contain at least 1 elements',
      displayName: 'display name should not be empty',
    });
    expect(e.message).toMatch(/^Check these fields/);
  });

  it('falls back on status for empty bodies', () => {
    expect(parseApiError(500, null).message).toMatch(/HTTP 500/);
    expect(parseApiError(403, {}).message).toMatch(/permission/);
  });
});
