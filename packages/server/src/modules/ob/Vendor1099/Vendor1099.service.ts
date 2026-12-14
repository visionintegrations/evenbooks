import { HttpStatus, Inject, Injectable, Logger } from '@nestjs/common';
import { Knex } from 'knex';
import { TENANCY_DB_CONNECTION } from '@/modules/Tenancy/TenancyDB/TenancyDB.constants';
import { ServiceError } from '@/modules/Items/ServiceError';
import { AuditLogService } from '@/modules/EE/AuditLogs/AuditLog.service';
import { ACCOUNT_TYPES } from '@/modules/Accounts/Accounts.constants';
import {
  BOX_CODES,
  BOX_NAMES,
  ERRORS,
  isBoxCode,
  MAX_YEAR,
  MIN_YEAR,
  thresholdsForYear,
} from './Vendor1099.constants';
import { maskTaxId, normaliseTaxId, TAX_ID_TYPES } from './taxId';
import { TaxIdCryptoService } from './TaxIdCrypto.service';
import { Vendor1099Reader } from './Vendor1099Reader.service';
import {
  build1099Detail,
  build1099Summary,
  Include1099,
  summaryToCsv,
} from './vendor1099.report';
import {
  EditAccountBoxesDto,
  EditVendorTaxProfileDto,
} from './dtos/Vendor1099.dto';

const EXPENSE_ACCOUNT_TYPES = new Set(
  ACCOUNT_TYPES.filter((t) => t.rootType === 'expense').map((t) => t.key),
);

export function parseYear(value: unknown): number {
  const year = Number(value);
  if (!Number.isInteger(year) || year < MIN_YEAR || year > MAX_YEAR) {
    throw new ServiceError(
      ERRORS.YEAR_INVALID,
      `The tax year must be a whole year between ${MIN_YEAR} and ${MAX_YEAR}.`,
    );
  }
  return year;
}

export function parseInclude(value: unknown): Include1099 {
  return value === 'above_threshold' ? 'above_threshold' : 'all';
}

/**
 * Evenbooks M7-3a: vendor 1099 profiles, the account-to-box map and the
 * cash-basis 1099 reports. Tax IDs are stored encrypted and only ever returned
 * masked; full IDs leave the server only in an ability-gated, audited export.
 */
@Injectable()
export class Vendor1099Service {
  private readonly logger = new Logger(Vendor1099Service.name);

  constructor(
    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,
    private readonly crypto: TaxIdCryptoService,
    private readonly reader: Vendor1099Reader,
    private readonly auditLog: AuditLogService,
  ) {}

  private async assertVendor(vendorId: number) {
    const vendor = await this.tenantKnex()('contacts')
      .where({ id: vendorId, contactService: 'vendor' })
      .first('id');
    if (!vendor) {
      throw new ServiceError(
        ERRORS.VENDOR_NOT_FOUND,
        'Vendor not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
  }

  private profileJson(vendorId: number, row: any) {
    return {
      vendor_id: vendorId,
      track_1099: !!(
        row &&
        (row.trackPayments === true || Number(row.trackPayments) === 1)
      ),
      tax_id_type: row?.taxIdType ?? null,
      tax_id_masked: maskTaxId(row?.taxIdType, row?.taxIdLast4),
      has_tax_id: !!row?.taxIdLast4,
      encryption_available: this.crypto.isAvailable(),
    };
  }

  public async getTaxProfile(vendorId: number) {
    await this.assertVendor(vendorId);
    const row = await this.tenantKnex()('obVendorTaxProfiles')
      .where({ vendorId })
      .first();
    return this.profileJson(vendorId, row);
  }

  public async editTaxProfile(vendorId: number, dto: EditVendorTaxProfileDto) {
    await this.assertVendor(vendorId);
    if (
      dto.tax_id_type !== undefined &&
      dto.tax_id_type !== null &&
      !TAX_ID_TYPES.includes(dto.tax_id_type)
    ) {
      throw new ServiceError(ERRORS.TAX_ID_TYPE_INVALID);
    }
    const patch: Record<string, unknown> = {
      trackPayments: !!dto.track_1099,
    };
    if (dto.tax_id_type !== undefined) patch.taxIdType = dto.tax_id_type;

    let taxIdChange: 'set' | 'cleared' | null = null;
    if (dto.tax_id === null || dto.tax_id === '') {
      patch.taxIdEncrypted = null;
      patch.taxIdLast4 = null;
      taxIdChange = 'cleared';
    } else if (dto.tax_id !== undefined) {
      const digits = normaliseTaxId(dto.tax_id);
      if (!digits) {
        throw new ServiceError(
          ERRORS.TAX_ID_INVALID,
          'A tax ID has 9 digits (dashes are allowed).',
        );
      }
      // Throws TAX_ID_ENCRYPTION_UNAVAILABLE before anything is written, so a
      // plain-text ID is never stored. The vendor id is bound into the
      // ciphertext, so a value copied to another vendor does not decrypt.
      patch.taxIdEncrypted = this.crypto.encrypt(digits, vendorId);
      patch.taxIdLast4 = digits.slice(-4);
      taxIdChange = 'set';
    }

    const knex = this.tenantKnex();
    await knex.transaction(async (trx) => {
      const existing = await trx('obVendorTaxProfiles')
        .where({ vendorId })
        .forUpdate()
        .first('id', 'taxIdType', 'taxIdLast4');
      // A stored tax ID always has a type (EIN or SSN): the mask and the
      // filing export depend on it.
      const hasTaxId =
        taxIdChange === 'set' ||
        (taxIdChange === null && !!existing?.taxIdLast4);
      const taxIdType =
        dto.tax_id_type !== undefined ? dto.tax_id_type : existing?.taxIdType;
      if (hasTaxId && !taxIdType) {
        throw new ServiceError(
          ERRORS.TAX_ID_TYPE_REQUIRED,
          'Choose the tax ID type (EIN or SSN) for this tax ID.',
        );
      }
      if (existing) {
        await trx('obVendorTaxProfiles')
          .where({ id: existing.id })
          .update({ ...patch, updatedAt: new Date() });
      } else {
        await trx('obVendorTaxProfiles').insert({
          vendorId,
          trackPayments: false,
          ...patch,
          createdAt: new Date(),
        });
      }
      if (taxIdChange) {
        // The audit row never carries any digits of the ID.
        await this.auditLog.record({
          trx,
          action: 'vendor_tax_id_changed',
          subject: 'Vendor',
          subjectId: vendorId,
          metadata: { change: taxIdChange },
        });
      }
    });
    return this.getTaxProfile(vendorId);
  }

  public getBoxes(yearValue: unknown) {
    const year = parseYear(yearValue);
    const t = thresholdsForYear(year);
    return {
      year,
      thresholds_source_year: t.source_year,
      thresholds_provisional: t.provisional,
      boxes: BOX_CODES.map((code) => ({
        code,
        name: BOX_NAMES[code],
        threshold: t.thresholds[code],
      })),
    };
  }

  public async getAccountBoxes() {
    const rows = await this.tenantKnex()('obTaxFormAccountBoxes as b')
      .join('accounts as a', 'a.id', 'b.accountId')
      .select('b.accountId', 'b.box', 'a.name', 'a.accountType')
      .orderBy('a.name');
    return {
      mappings: rows.map((r: any) => ({
        account_id: Number(r.accountId),
        account_name: r.name,
        account_type: r.accountType,
        box: r.box,
      })),
    };
  }

  public async editAccountBoxes(dto: EditAccountBoxesDto) {
    const mappings = dto.mappings ?? [];
    const seen = new Set<number>();
    for (const m of mappings) {
      if (!isBoxCode(m.box)) {
        throw new ServiceError(
          ERRORS.BOX_UNKNOWN,
          `Unknown 1099 box ${m.box}.`,
        );
      }
      if (seen.has(m.account_id)) {
        throw new ServiceError(
          ERRORS.ACCOUNT_DUPLICATED,
          'An account can be mapped to one box only.',
          { account_id: m.account_id },
        );
      }
      seen.add(m.account_id);
    }
    const ids = [...seen];
    const accounts = ids.length
      ? await this.tenantKnex()('accounts')
          .whereIn('id', ids)
          .select('id', 'accountType')
      : [];
    const typeById = new Map(
      accounts.map((a: any) => [Number(a.id), String(a.accountType)]),
    );
    for (const id of ids) {
      if (!EXPENSE_ACCOUNT_TYPES.has(typeById.get(id) ?? '')) {
        throw new ServiceError(
          ERRORS.ACCOUNT_NOT_EXPENSE_TYPE,
          'Only expense accounts can be mapped to a 1099 box.',
          { account_id: id },
        );
      }
    }
    await this.tenantKnex().transaction(async (trx) => {
      await trx('obTaxFormAccountBoxes').delete();
      // Row by row: multi-row insert through Objection is PostgreSQL-only.
      for (const m of mappings) {
        await trx('obTaxFormAccountBoxes').insert({
          accountId: m.account_id,
          box: m.box,
          createdAt: new Date(),
        });
      }
    });
    return this.getAccountBoxes();
  }

  public async summary(yearValue: unknown, includeValue: unknown) {
    const year = parseYear(yearValue);
    return build1099Summary(
      await this.reader.load(year),
      parseInclude(includeValue),
    );
  }

  public async detail(yearValue: unknown, vendorIdValue: unknown) {
    const year = parseYear(yearValue);
    let vendorId: number | undefined;
    if (vendorIdValue !== undefined && vendorIdValue !== '') {
      vendorId = Number(vendorIdValue);
      // A bad id must not silently widen the report to every vendor.
      if (!Number.isInteger(vendorId) || vendorId <= 0) {
        throw new ServiceError(
          ERRORS.VENDOR_ID_INVALID,
          'vendor_id must be a positive whole number.',
        );
      }
    }
    return build1099Detail(await this.reader.load(year), vendorId);
  }

  /**
   * CSV for a filing service. Full IDs need the caller to hold the export
   * ability (checked by the controller); every export is audit-logged.
   */
  public async exportSummary(
    yearValue: unknown,
    includeValue: unknown,
    fullTaxIds: boolean,
  ) {
    const year = parseYear(yearValue);
    const include = parseInclude(includeValue);
    const summary = build1099Summary(await this.reader.load(year), include);

    const full = new Map<number, string>();
    let maskedFallbacks = 0;
    if (fullTaxIds) {
      const ids = summary.vendors.map((v) => v.vendor_id);
      const rows = ids.length
        ? await this.tenantKnex()('obVendorTaxProfiles')
            .whereIn('vendorId', ids)
            .whereNotNull('taxIdEncrypted')
            .select('vendorId', 'taxIdEncrypted')
        : [];
      for (const r of rows as any[]) {
        try {
          full.set(
            Number(r.vendorId),
            this.crypto.decrypt(r.taxIdEncrypted, Number(r.vendorId)),
          );
        } catch (e) {
          if (e instanceof ServiceError) throw e;
          // Unreadable (key changed): the row falls back to the masked ID.
          maskedFallbacks += 1;
          this.logger.warn(
            `Tax ID for vendor ${r.vendorId} could not be decrypted; exported masked.`,
          );
        }
      }
    }
    await this.auditLog.record({
      action: fullTaxIds
        ? 'vendor_1099_exported_full_tax_ids'
        : 'vendor_1099_exported',
      subject: 'Vendor',
      metadata: {
        year,
        include,
        fullTaxIds,
        vendors: summary.vendors.length,
        ...(fullTaxIds ? { maskedFallbacks } : {}),
      },
    });
    return {
      filename: `1099-summary-${year}.csv`,
      csv: summaryToCsv(summary, full),
    };
  }
}
