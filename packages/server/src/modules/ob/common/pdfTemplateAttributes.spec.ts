import { sanitizePdfTemplateAttributes } from '@/modules/PdfTemplate/utils/sanitizePdfTemplateAttributes';
import { CreatePdfTemplateService } from '@/modules/PdfTemplate/commands/CreatePdfTemplate.service';
import { EditPdfTemplateService } from '@/modules/PdfTemplate/commands/EditPdfTemplate.service';
import { GetPdfTemplateTransformer } from '@/modules/PdfTemplate/queries/GetPdfTemplate.transformer';

/**
 * Saved PDF templates keep only style attributes: the company address always comes from the
 * organization's address settings, so it is neither stored nor returned.
 */
const ATTRS = {
  companyAddress: '1 Main St',
  primaryColor: '#123456',
  showDueDate: false,
};

const modelWith = (saved: { insert?: any; update?: any }) =>
  (() => ({
    query: () => {
      const b: any = {
        findById: () => b,
        throwIfNotFound: () => Promise.resolve({ id: 5 }),
        insert: (row: any) => {
          saved.insert = row;
          return Promise.resolve({ id: 5, ...row });
        },
        where: () => b,
        update: (row: any) => {
          saved.update = row;
          return Promise.resolve(1);
        },
      };
      return b;
    },
  })) as any;

const uow = { withTransaction: (fn: any) => fn({}) } as any;
const events = { emitAsync: jest.fn(() => Promise.resolve([])) } as any;

describe('pdf template attributes', () => {
  it('drops the company address when sanitizing', () => {
    expect(sanitizePdfTemplateAttributes(ATTRS)).toEqual({
      primaryColor: '#123456',
      showDueDate: false,
    });
  });

  it('does not store the company address on create', async () => {
    const saved: any = {};
    const service = new (CreatePdfTemplateService as any)(
      uow,
      events,
      modelWith(saved),
    );
    await service.createPdfTemplate({
      templateName: 'Mine',
      resource: 'SaleInvoice',
      attributes: { ...ATTRS },
    });
    expect(saved.insert.attributes).not.toHaveProperty('companyAddress');
    expect(saved.insert.attributes.primaryColor).toBe('#123456');
  });

  it('does not store the company address on edit', async () => {
    const saved: any = {};
    const service = new EditPdfTemplateService(modelWith(saved), uow, events);
    await service.editPdfTemplate(5, {
      templateName: 'Mine',
      attributes: { ...ATTRS },
    } as any);
    expect(saved.update.attributes).not.toHaveProperty('companyAddress');
    expect(saved.update.attributes.showDueDate).toBe(false);
  });

  it('does not return a company address saved on an older template', () => {
    const transformer = new GetPdfTemplateTransformer();
    transformer.setContext({ exportAls: { isExport: false } });
    const dto = transformer.work({
      id: 5,
      templateName: 'Old',
      resource: 'SaleInvoice',
      createdAt: '2026-01-01',
      attributes: { ...ATTRS },
      companyLogoUri: null,
    });
    expect(dto.attributes).not.toHaveProperty('companyAddress');
    expect(dto.attributes.primaryColor).toBe('#123456');
  });
});
