import { formatAddressHtml, withoutTenantOwnedAttributes } from './pdfAddress';
import {
  contactAddressTextFormat,
  defaultOrganizationAddressFormat,
  organizationAddressTextFormat,
} from '@/utils/address-text-format';
import { mergePdfTemplateWithDefaultAttributes } from '@/modules/SaleInvoices/utils';
import { TenantMetadata } from '@/modules/System/models/TenantMetadataModel';
import { SaleInvoicePdfTemplate } from '@/modules/SaleInvoices/queries/SaleInvoicePdfTemplate.service';
import { defaultInvoicePdfTemplateAttributes } from '@/modules/SaleInvoices/constants';

const SCRIPT = '<script>alert(1)</script>';
const IMG = '<img src=x onerror=alert(1)>';

describe('pdfAddress', () => {
  describe('formatAddressHtml', () => {
    it('escapes markup in every value and keeps the template line breaks', () => {
      const html = formatAddressHtml('<strong>{NAME}</strong>\n{A1}\n{A2}', {
        NAME: 'Acme & Co',
        A1: SCRIPT,
        A2: IMG,
      });
      expect(html).toBe(
        '<strong>Acme &amp; Co</strong><br />' +
          '&lt;script&gt;alert(1)&lt;/script&gt;<br />' +
          '&lt;img src=x onerror=alert(1)&gt;',
      );
    });

    it('drops empty lines', () => {
      expect(formatAddressHtml('{A}\n{B}\n{C}', { A: 'one', C: 'three' })).toBe(
        'one<br />three',
      );
    });

    it('turns a line break inside a value into a break after escaping', () => {
      expect(formatAddressHtml('{A}', { A: '<b>x</b>\ny' })).toBe(
        '&lt;b&gt;x&lt;/b&gt;<br />y',
      );
    });
  });

  describe('company address', () => {
    it('escapes markup in the company address', () => {
      const html = organizationAddressTextFormat(
        defaultOrganizationAddressFormat,
        {
          organizationName: IMG,
          address1: SCRIPT,
          address2: '"quoted" & \'single\'',
          city: 'Springfield',
          state: 'IL',
          postalCode: '62701',
          country: 'United States',
          phone: '555-0100',
        },
      );
      expect(html).not.toMatch(/<script|<img/i);
      expect(html).toContain(
        '<strong>&lt;img src=x onerror=alert(1)&gt;</strong>',
      );
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
      expect(html).toContain('&quot;quoted&quot; &amp; &#39;single&#39;');
      expect(html).toContain('Springfield IL 62701<br />United States');
    });

    it('escapes markup in the tenant metadata address', () => {
      const meta = TenantMetadata.fromJson({
        tenantId: 1,
        name: 'Acme',
        baseCurrency: 'USD',
        location: 'US',
        address: { address1: SCRIPT, city: IMG },
      });
      const html = meta.addressTextFormatted;
      expect(html).not.toMatch(/<script|<img/i);
      expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    });

    it('escapes markup in the customer address', () => {
      const html = contactAddressTextFormat({
        displayName: SCRIPT,
        billingAddress1: IMG,
      });
      expect(html).toBe(
        '&lt;script&gt;alert(1)&lt;/script&gt;<br />' +
          '&lt;img src=x onerror=alert(1)&gt;',
      );
    });
  });

  describe('template attributes', () => {
    it('removes tenant-owned attributes', () => {
      expect(
        withoutTenantOwnedAttributes({
          companyAddress: SCRIPT,
          primaryColor: '#000',
        }),
      ).toEqual({ primaryColor: '#000' });
      expect(withoutTenantOwnedAttributes(undefined)).toEqual({});
    });

    it('ignores a template attribute override of the company address', () => {
      const merged = mergePdfTemplateWithDefaultAttributes(
        { companyAddress: SCRIPT, primaryColor: '#123456' },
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
  });
});
