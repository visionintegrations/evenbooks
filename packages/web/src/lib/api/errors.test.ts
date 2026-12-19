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

  it('says in plain words that company creation is unavailable or a company is suspended', () => {
    const a = parseApiError(503, { errors: [{ type: 'COMPANY_CREATION_UNAVAILABLE' }] });
    expect(a.message).toMatch(/can’t be checked right now/);
    const b = parseApiError(403, { errors: [{ type: 'COMPANY_SUSPENDED', message: 'x' }] });
    expect(b.message).toMatch(/suspended by the person who runs this server/);
    expect(b.codes).toEqual(['COMPANY_SUSPENDED']);
  });

  it('keeps the code of a 429 that carries service errors, and words a bare throttler 429', () => {
    const coded = parseApiError(429, { errors: [{ statusCode: 429, type: 'TOO_MANY_TESTS', message: 'x' }] });
    expect(coded.codes).toEqual(['TOO_MANY_TESTS']);
    const bare = parseApiError(429, { statusCode: 429, message: 'ThrottlerException: Too Many Requests' });
    expect(bare.codes).toEqual([]);
    expect(bare.message).toMatch(/Too many attempts/);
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

  it('maps estimate, progress invoice and delayed charge codes to our own messages and fields', () => {
    const over = parseApiError(400, {
      errors: [{ type: 'PROGRESS_INVOICE_EXCEEDS_REMAINING', message: 'x' }],
    });
    expect(over.codes).toEqual(['PROGRESS_INVOICE_EXCEEDS_REMAINING']);
    expect(over.message).toMatch(/left to invoice/);
    expect(parseApiError(400, { errors: [{ type: 'SALE_ESTIMATE_NUMBER_EXISTANCE' }] }).fieldErrors).toEqual({
      invoiceNo: 'This estimate number is already used.',
    });
    expect(parseApiError(410, { errors: [{ type: 'ESTIMATE_LINK_EXPIRED' }] }).message).toMatch(/expired/);
    expect(parseApiError(400, { errors: [{ type: 'DELAYED_LINE_INVALID' }] }).fieldErrors.lines).toMatch(
      /quantity/,
    );
    expect(parseApiError(503, { errors: [{ type: 'PDF_RENDER_FAILED' }] }).message).toMatch(/PDF service/);
  });

  it('maps billable expense codes (M7-3b) to plain English', () => {
    const billed = parseApiError(400, { errors: [{ type: 'BILLABLE_LINE_BILLED' }] });
    expect(billed.fieldErrors.lines).toMatch(/already on a customer invoice/);
    expect(billed.message).toMatch(/already on a customer invoice/);
    expect(parseApiError(400, { errors: [{ type: 'BILLABLE_CHARGE_NOT_OPEN' }] }).message).toMatch(
      /already on another invoice/,
    );
    expect(parseApiError(400, { errors: [{ type: 'BILLABLE_MARKUP_INVALID' }] }).message).toMatch(/1000/);
    expect(parseApiError(404, { errors: [{ type: 'BILLABLE_CHARGE_NOT_FOUND' }] }).message).toMatch(
      /no longer exists/,
    );
  });

  it('explains classic landed-cost, branch and warehouse refusals in plain words (P10a)', () => {
    const landed = parseApiError(400, {
      errors: [{ type: 'BILL_HAS_ASSOCIATED_LANDED_COSTS', message: 'x' }],
    });
    expect(landed.codes).toEqual(['BILL_HAS_ASSOCIATED_LANDED_COSTS']);
    expect(landed.message).toMatch(/spread to other purchases/);
    expect(parseApiError(400, { errors: [{ type: 'BRANCH_ID_REQUIRED' }] }).message).toMatch(/branches/);
    expect(parseApiError(400, { errors: [{ type: 'WAREHOUSE_ID_NOT_FOUND' }] }).message).toMatch(
      /warehouses/,
    );
  });
});
