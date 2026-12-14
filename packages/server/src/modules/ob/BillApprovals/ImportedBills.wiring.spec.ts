import 'reflect-metadata';

/**
 * Regression: ImportedBills.service once imported OpeningBalances.service, which imports
 * QboImport.service, which imports ImportedBills.service. When the bill approvals module loaded
 * first, QboImportService's constructor metadata recorded `undefined` for ImportedBillsService and
 * the @Optional() injection silently fell back to the raw engine (imports skipped approval).
 */
describe('ImportedBillsService wiring', () => {
  it('QboImportService sees ImportedBillsService when bill approvals load first', () => {
    jest.isolateModules(() => {
      const { ImportedBillsService } = require('./ImportedBills.service');
      const { QboImportService } = require('../Migration/QboImport.service');
      const params: unknown[] =
        Reflect.getMetadata('design:paramtypes', QboImportService) ?? [];
      expect(ImportedBillsService).toBeDefined();
      expect(params).toContain(ImportedBillsService);
    });
  });
});
