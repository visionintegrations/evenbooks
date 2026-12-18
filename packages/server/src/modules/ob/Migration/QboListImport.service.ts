import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';
import { ClassConstructor } from 'class-transformer';
import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ItemCategoryApplication } from '@/modules/ItemCategories/ItemCategory.application';
import {
  CreateItemCategoryDto,
  EditItemCategoryDto,
} from '@/modules/ItemCategories/dtos/ItemCategory.dto';
import { TaxRatesApplication } from '@/modules/TaxRates/TaxRate.application';
import { CreateTaxRateDto } from '@/modules/TaxRates/dtos/TaxRate.dto';
import { FeaturesManager } from '@/modules/Features/FeaturesManager';
import { Features } from '@/common/types/Features';
import { toEditDto as validateDto } from '../Integrations/IntegrationsUpsert.service';
import { ImportOptions, migrationSource } from './QboImport.service';
import { COMMIT_BUDGET_MS } from './QboTxnImport.service';
import { readSheetWithSpec } from './qbo/QboSheet';
import {
  LIST_COLUMNS,
  ListIndex,
  ListPlannedRow,
  ListResource,
  planListRows,
} from './qbo/QboListPlanner';

const idOf = (record: any): number =>
  typeof record === 'number' ? record : Number(record?.id);

const errorOf = (e: any) => ({
  code:
    e?.errorType ||
    e?.response?.errors?.[0]?.type ||
    e?.response?.error ||
    e?.code ||
    'IMPORT_ROW_FAILED',
  message:
    e?.message ||
    (Array.isArray(e?.response?.message)
      ? e.response.message.join('; ')
      : String(e)),
});

/**
 * Evenbooks M8 G38 slice 2: item categories and tax rates from a file, through the engine's own create/edit
 * commands. Matched on their natural key (category name, tax code), so a re-import changes nothing.
 * See docs/evenbooks/design/m8-g38-import.md ("Slice 2").
 */
@Injectable()
export class QboListImportService {
  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly moduleRef: ModuleRef,
  ) {}

  private db() {
    return this.tenantKnex();
  }

  private async engine<T>(type: ClassConstructor<T>): Promise<T> {
    try {
      return this.moduleRef.get(type, { strict: false });
    } catch {
      return this.moduleRef.resolve(type, ContextIdFactory.create(), {
        strict: false,
      });
    }
  }

  /** Overridable in tests; same time box as transaction commits. */
  commitBudgetMs = COMMIT_BUDGET_MS;

  /** Tax rates follow the engine's guard on its own tax-rate routes: refused while sales tax is off. */
  async assertAvailable(resource: ListResource) {
    if (resource !== 'tax-rates') return;
    const features = await this.engine(FeaturesManager);
    if (!(await features.accessible(Features.SALES_TAX))) {
      throw new ServiceError(
        'SALES_TAX_FEATURE_NOT_ENABLED',
        'Sales tax is turned off. Turn it on before importing tax rates.',
      );
    }
  }

  async buildIndex(resource: ListResource): Promise<ListIndex> {
    if (resource === 'item-categories') {
      return {
        categories: await this.db()('itemsCategories').select(
          'id',
          'name',
          'description',
        ),
        taxRates: [],
      };
    }
    return {
      categories: [],
      taxRates: await this.db()('taxRates').select(
        'id',
        'code',
        'name',
        'rate',
        'description',
      ),
    };
  }

  async plan(resource: ListResource, buffer: Buffer, options: ImportOptions) {
    const source = migrationSource(options.source);
    await this.assertAvailable(resource);
    const sheet = readSheetWithSpec(LIST_COLUMNS[resource], buffer);
    if (sheet.missing.length) {
      throw new ServiceError(
        'IMPORT_COLUMNS_MISSING',
        `The file has no ${sheet.missing.join(', ')} column.`,
        { missing: sheet.missing, columns: sheet.columns },
      );
    }
    const index = await this.buildIndex(resource);
    return { source, sheet, rows: planListRows(resource, sheet.rows, index) };
  }

  private summary(
    resource: ListResource,
    source: string,
    rows: ListPlannedRow[],
  ) {
    const errorRows = rows.filter((r) => r.errors.length).length;
    return {
      resource,
      source,
      totalRows: rows.length,
      validRows: rows.length - errorRows,
      errorRows,
      rows: rows.map((r) => ({
        row: r.row,
        rows: r.rows,
        key: r.key,
        action: r.action,
        entityId: r.entityId ?? null,
        errors: r.errors,
        warnings: r.warnings,
        data: r.data,
      })),
    };
  }

  async dryRun(resource: ListResource, buffer: Buffer, options: ImportOptions) {
    const { source, sheet, rows } = await this.plan(resource, buffer, options);
    return { ...this.summary(resource, source, rows), columns: sheet.columns };
  }

  async commit(resource: ListResource, buffer: Buffer, options: ImportOptions) {
    const { source, rows } = await this.plan(resource, buffer, options);
    const invalid = rows.filter((r) => r.errors.length);
    if (invalid.length && !options.skipInvalid) {
      throw new ServiceError(
        'IMPORT_VALIDATION_FAILED',
        `${invalid.length} of ${rows.length} rows have errors. Fix them, or commit with skip_invalid to import the valid ones only.`,
        this.summary(resource, source, rows),
        HttpStatus.BAD_REQUEST,
      );
    }
    const counts = { created: 0, updated: 0, matched: 0, failed: 0 };
    const results: any[] = [];
    // Large files: time-boxed batches; the caller resumes at next_batch_start (as transaction commits do).
    const batchStart = Math.max(0, Math.floor(Number(options.batchStart) || 0));
    const started = Date.now();
    let nextBatchStart: number | null = null;
    for (let i = batchStart; i < rows.length; i++) {
      if (i > batchStart && Date.now() - started >= this.commitBudgetMs) {
        nextBatchStart = i;
        break;
      }
      const r = rows[i];
      if (r.errors.length) continue;
      try {
        let id = r.entityId ?? null;
        if (r.action === 'create') id = await this.create(resource, r.dto);
        else if (r.action === 'update') await this.edit(resource, id, r.dto);
        counts[
          r.action === 'create'
            ? 'created'
            : r.action === 'update'
              ? 'updated'
              : 'matched'
        ]++;
        results.push({ row: r.row, key: r.key, action: r.action, id });
      } catch (e) {
        counts.failed++;
        results.push({
          row: r.row,
          key: r.key,
          action: r.action,
          id: null,
          error: errorOf(e),
        });
      }
    }
    return {
      resource,
      source,
      totalRows: rows.length,
      skipped: invalid.length,
      ...counts,
      rows: results,
      batchStart,
      nextBatchStart,
    };
  }

  private async create(resource: ListResource, body: object): Promise<number> {
    if (resource === 'item-categories') {
      const app = await this.engine(ItemCategoryApplication);
      return idOf(
        await app.createItemCategory(
          await validateDto(CreateItemCategoryDto, body),
        ),
      );
    }
    const app = await this.engine(TaxRatesApplication);
    return idOf(
      await app.createTaxRate(await validateDto(CreateTaxRateDto, body)),
    );
  }

  /** Only categories are edited (description); tax rates are never changed by an import. */
  private async edit(resource: ListResource, id: number, body: object) {
    if (resource !== 'item-categories') return;
    const app = await this.engine(ItemCategoryApplication);
    await app.editItemCategory(
      id,
      await validateDto(EditItemCategoryDto, body),
    );
  }
}
