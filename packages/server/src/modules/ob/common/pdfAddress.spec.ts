import {
  formatAddressHtml,
  formatAddressText,
  organizationAddressText,
  withoutTenantOwnedAttributes,
} from './pdfAddress';
import {
  contactAddressTextFormat,
  defaultOrganizationAddressFormat,
  organizationAddressTextFormat,
} from '@/utils/address-text-format';
import { mergePdfTemplateWithDefaultAttributes } from '@/modules/SaleInvoices/utils';
import { TenantMetadata } from '@/modules/System/models/TenantMetadataModel';
import { SaleInvoicePdfTemplate } from '@/modules/SaleInvoices/queries/SaleInvoicePdfTemplate.service';
import { defaultInvoicePdfTemplateAttributes } from '@/modules/SaleInvoices/constants';
import { SaleEstimatePdfTemplate } from '@/modules/SaleInvoices/queries/SaleEstimatePdfTemplate.service';

const BOLD = '<b>x</b>';
const IMG = '<img src=x>';
const BOLD_ESCAPED = '&lt;b&gt;x&lt;/b&gt;';
const IMG_ESCAPED = '&lt;img src=x&gt;';

describe('pdfAddress', () => {
  describe('formatAddressHtml', () => {
    it('escapes markup in every value and keeps the template line breaks', () => {
      const html = formatAddressHtml('<strong>{NAME}</strong>\n{A1}\n{A2}', {
        NAME: 'Acme & Co',
        A1: BOLD,
        A2: IMG,
      });
      expect(html).toBe(
        `<strong>Acme &amp; Co</strong><br />${BOLD_ESCAPED}<br />${IMG_ESCAPED}`,
      );
    });

    it('drops empty lines', () => {
      expect(formatAddressHtml('{A}\n{B}\n{C}', { A: 'one', C: 'three' })).toBe(
        'one<br />three',
      );
    });

    it('turns a line break inside a value into a break after escaping', () => {
      expect(formatAddressHtml('{A}', { A: `${BOLD}\ny` })).toBe(
        `${BOLD_ESCAPED}<br />y`,
      );
    });

    it('does not expand placeholders found inside a value', () => {
      expect(
        formatAddressHtml('{ADDRESS_1}\n{CITY}', {
          ADDRESS_1: 'Suite {CITY}',
          CITY: 'Springfield',
        }),
      ).toBe('Suite {CITY}<br />Springfield');
    });
  });

  describe('formatAddressText', () => {
    it('joins the lines with line breaks and leaves values unescaped', () => {
      expect(
        formatAddressText('{A}\n{B}\n{C} {D}', {
          A: `O'Brien & "Sons"`,
          C: 'Springfield',
          D: '62701',
        }),
      ).toBe(`O'Brien & "Sons"\nSpringfield 62701`);
    });
  });

  describe('organizationAddressText', () => {
    it('builds a plain-text organization address', () => {
      expect(
        organizationAddressText({
          name: `O'Brien & Co`,
          location: 'US',
          address: {
            address1: '1 "Main" St',
            city: 'Springfield',
            stateProvince: 'IL',
            postalCode: '62701',
          },
        }),
      ).toBe(`1 "Main" St\nSpringfield IL 62701\nUnited States`);
      expect(organizationAddressText(null)).toBeNull();
    });
  });

  describe('company address', () => {
    it('escapes markup in the company address', () => {
      const html = organizationAddressTextFormat(
        defaultOrganizationAddressFormat,
        {
          organizationName: IMG,
          address1: BOLD,
          address2: '"quoted" & \'single\'',
          city: 'Springfield',
          state: 'IL',
          postalCode: '62701',
          country: 'United States',
          phone: '555-0100',
        },
      );
      expect(html).not.toMatch(/<b>|<img/i);
      expect(html).toContain(`<strong>${IMG_ESCAPED}</strong>`);
      expect(html).toContain(BOLD_ESCAPED);
      expect(html).toContain('&quot;quoted&quot; &amp; &#39;single&#39;');
      expect(html).toContain('Springfield IL 62701<br />United States');
    });

    it('escapes markup in the tenant metadata address', () => {
      const meta = TenantMetadata.fromJson({
        tenantId: 1,
        name: 'Acme',
        baseCurrency: 'USD',
        location: 'US',
        address: { address1: BOLD, city: IMG },
      });
      const html = meta.addressTextFormatted;
      expect(html).not.toMatch(/<b>|<img/i);
      expect(html).toContain(BOLD_ESCAPED);
    });

    it('escapes markup in the customer address', () => {
      const html = contactAddressTextFormat({
        displayName: BOLD,
        billingAddress1: IMG,
      });
      expect(html).toBe(`${BOLD_ESCAPED}<br />${IMG_ESCAPED}`);
    });
  });

  describe('template attributes', () => {
    it('removes tenant-owned attributes', () => {
      expect(
        withoutTenantOwnedAttributes({
          companyAddress: BOLD,
          primaryColor: '#000',
        }),
      ).toEqual({ primaryColor: '#000' });
      expect(withoutTenantOwnedAttributes(undefined)).toEqual({});
    });

    it('ignores a template attribute override of the company address', () => {
      const merged = mergePdfTemplateWithDefaultAttributes(
        { companyAddress: BOLD, primaryColor: '#123456' },
        { companyAddress: 'Acme<br />1 Main St', primaryColor: '#000000' },
      );
      expect(merged.companyAddress).toBe('Acme<br />1 Main St');
      expect(merged.primaryColor).toBe('#123456');
    });

    it('builds the invoice company address only from the organization', async () => {
      const service = new SaleInvoicePdfTemplate(
        {
          getPdfTemplate: jest.fn().mockResolvedValue({
            id: 7,
            attributes: { companyAddress: IMG, showDueDate: false },
            companyLogoUri: '',
          }),
        } as any,
        {
          execute: jest.fn().mockResolvedValue({
            companyName: 'Acme',
            companyAddress: '<strong>Acme</strong><br />1 Main St',
          }),
        } as any,
      );
      const result = await service.getInvoicePdfTemplate(7);
      expect(result.attributes.companyAddress).toBe(
        '<strong>Acme</strong><br />1 Main St',
      );
      expect(result.attributes.showDueDate).toBe(false);
      expect(defaultInvoicePdfTemplateAttributes).toHaveProperty(
        'companyAddress',
      );
    });

    it('builds the estimate company address only from the organization', async () => {
      const service = new SaleEstimatePdfTemplate(
        {
          getPdfTemplate: jest.fn().mockResolvedValue({
            id: 9,
            attributes: { companyAddress: IMG, showDueDate: false },
            companyLogoUri: '',
          }),
        } as any,
        {
          execute: jest.fn().mockResolvedValue({
            companyName: 'Acme',
            companyAddress: '<strong>Acme</strong><br />1 Main St',
          }),
        } as any,
      );
      const result = await service.getEstimatePdfTemplate(9);
      expect(result.attributes.companyAddress).toBe(
        '<strong>Acme</strong><br />1 Main St',
      );
    });
  });
});
