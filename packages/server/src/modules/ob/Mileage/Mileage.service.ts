import { Inject, Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Customer } from '@/modules/Customers/models/Customer';
import { Account } from '@/modules/Accounts/models/Account.model';
import { SETTINGS_PROVIDER } from '@/modules/Settings/Settings.types';
import { SettingsStore } from '@/modules/Settings/SettingsStore';
import { Knex } from 'knex';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { BillableChargesService } from '@/modules/ob/Billables/BillableCharges.service';
import { ObBillableCharge } from '@/modules/ob/Billables/models/ObBillableCharge.model';
import type { DesiredCharge } from '@/modules/ob/Billables/Billables.utils';
import {
  OB_BILLABLE_CHARGES_RELEASED,
  ObBillableChargesReleasedPayload,
} from '@/modules/ob/Billables/Billables.events';
import { ObVehicle } from './models/ObVehicle.model';
import { ObTrip } from './models/ObTrip.model';
import { ObMileageRate } from './models/ObMileageRate.model';
import {
  MileageError,
  MileageRateRow,
  assertTripBillingRules,
  datesWithoutRate,
  formatScaled,
  isoDate,
  mileageError,
  parseMiles,
  parseRate,
  parseScaled,
  rateInForce,
  scaledToNumber,
  tripDeductionCents,
} from './mileage.utils';
import {
  MileageDeductionQueryDto,
  MileageRateDto,
  MileageSettingsDto,
  TripDto,
  TripsQueryDto,
  VehicleDto,
  VehiclesQueryDto,
} from './dtos/Mileage.dto';
import {
  TRIP_SOURCE_TYPE,
  assertMileageIncomeAccount,
  desiredTripCharge,
  tripBilledChanges,
  tripBillingStatus,
} from './tripBilling.utils';
import { parseTripColumnFilters, viewTrips } from './tripList.utils';

export const MILEAGE_SETTINGS_GROUP = 'ob_mileage';

const day = (v: unknown) => (v ? moment(v as any).format('YYYY-MM-DD') : null);

const isDuplicate = (e: any) =>
  e?.code === 'ER_DUP_ENTRY' ||
  e?.nativeError?.code === 'ER_DUP_ENTRY' ||
  e?.name === 'UniqueViolationError';

const isForeignKey = (e: any) =>
  ['ER_ROW_IS_REFERENCED_2', 'ER_ROW_IS_REFERENCED'].includes(
    e?.code ?? e?.nativeError?.code,
  ) || e?.name === 'ForeignKeyViolationError';

const textOrNull = (v: unknown) => {
  const s = typeof v === 'string' ? v.trim() : '';
  return s ? s : null;
};

/** Evenbooks M7-3d: vehicles, trips, mileage rates, settings and the deduction report. */
@Injectable()
export class MileageService {
  constructor(
    private readonly cls: ClsService,
    @Inject(ObVehicle.name)
    private readonly vehicleModel: TenantModelProxy<typeof ObVehicle>,
    @Inject(ObTrip.name)
    private readonly tripModel: TenantModelProxy<typeof ObTrip>,
    @Inject(ObMileageRate.name)
    private readonly rateModel: TenantModelProxy<typeof ObMileageRate>,
    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,
    @Inject(Account.name)
    private readonly accountModel: TenantModelProxy<typeof Account>,
    @Inject(SETTINGS_PROVIDER)
    private readonly settingsStore: (
      trx?: Knex.Transaction,
    ) => Promise<SettingsStore>,
    private readonly uow: UnitOfWork,
    private readonly tenancyContext: TenancyContext,
    private readonly billableCharges: BillableChargesService,
  ) {}

  /* -------------------------------- vehicles ------------------------------- */

  private serializeVehicle(v: ObVehicle) {
    return {
      id: v.id,
      name: v.name,
      description: v.description ?? null,
      active: Boolean(v.active),
    };
  }

  public async findVehicleOrFail(id: number) {
    const v = await this.vehicleModel().query().findById(id);
    if (!v) throw mileageError(MileageError.VEHICLE_NOT_FOUND);
    return v;
  }

  public async listVehicles(q: VehiclesQueryDto) {
    const status = q.status || 'all';
    const rows = await this.vehicleModel()
      .query()
      .onBuild((b) => {
        if (status === 'active') b.where('active', true);
        if (status === 'inactive') b.where('active', false);
      })
      .orderBy('name');
    return { data: rows.map((v) => this.serializeVehicle(v)) };
  }

  public async getVehicle(id: number) {
    return this.serializeVehicle(await this.findVehicleOrFail(id));
  }

  private vehicleValues(dto: VehicleDto) {
    const name = textOrNull(dto.name);
    if (!name) throw mileageError(MileageError.VEHICLE_NAME_REQUIRED);
    return {
      name,
      description: textOrNull(dto.description),
      ...(dto.active === undefined || dto.active === null
        ? {}
        : { active: Boolean(dto.active) }),
    };
  }

  public async createVehicle(dto: VehicleDto) {
    const values = this.vehicleValues(dto);
    const v = await this.vehicleModel()
      .query()
      .insert({ active: true, ...values } as any);
    return this.getVehicle(v.id);
  }

  public async editVehicle(id: number, dto: VehicleDto) {
    const values = this.vehicleValues(dto);
    await this.findVehicleOrFail(id);
    await this.vehicleModel()
      .query()
      .patchAndFetchById(id, values as any);
    return this.getVehicle(id);
  }

  public async deleteVehicle(id: number) {
    await this.findVehicleOrFail(id);
    const used = await this.tripModel().query().where('vehicle_id', id).first();
    if (used) throw mileageError(MileageError.VEHICLE_IN_USE);
    try {
      await this.vehicleModel().query().deleteById(id);
    } catch (e) {
      // A trip saved in between: the foreign key refuses the delete.
      if (isForeignKey(e)) throw mileageError(MileageError.VEHICLE_IN_USE);
      throw e;
    }
    return { id, deleted: true };
  }

  /* ---------------------------------- rates -------------------------------- */

  private serializeRate(r: ObMileageRate) {
    return {
      id: r.id,
      effectiveFrom: day(r.effectiveFrom),
      ratePerMile: scaledToNumber(parseScaled(String(r.ratePerMile), 4)!, 4),
    };
  }

  private async allRates(): Promise<ObMileageRate[]> {
    return this.rateModel().query().orderBy('effective_from', 'desc');
  }

  public async listRates() {
    const rows = await this.allRates();
    return { data: rows.map((r) => this.serializeRate(r)) };
  }

  public async getRate(id: number) {
    const r = await this.rateModel().query().findById(id);
    if (!r) throw mileageError(MileageError.MILEAGE_RATE_NOT_FOUND);
    return this.serializeRate(r);
  }

  private async rateValues(dto: MileageRateDto, excludeId?: number) {
    const rate = parseRate(dto.ratePerMile);
    const effectiveFrom = day(dto.effectiveFrom)!;
    const taken = await this.rateModel()
      .query()
      .where('effective_from', effectiveFrom)
      .onBuild((b) => {
        if (excludeId) b.whereNot('id', excludeId);
      })
      .first();
    if (taken) throw mileageError(MileageError.MILEAGE_RATE_DUPLICATE_DATE);
    return { effectiveFrom, ratePerMile: formatScaled(rate, 4) };
  }

  public async createRate(dto: MileageRateDto) {
    const values = await this.rateValues(dto);
    try {
      const r = await this.rateModel()
        .query()
        .insert(values as any);
      return this.getRate(r.id);
    } catch (e) {
      if (isDuplicate(e)) {
        throw mileageError(MileageError.MILEAGE_RATE_DUPLICATE_DATE);
      }
      throw e;
    }
  }

  public async editRate(id: number, dto: MileageRateDto) {
    await this.getRate(id);
    const values = await this.rateValues(dto, id);
    try {
      await this.rateModel()
        .query()
        .patchAndFetchById(id, values as any);
    } catch (e) {
      if (isDuplicate(e)) {
        throw mileageError(MileageError.MILEAGE_RATE_DUPLICATE_DATE);
      }
      throw e;
    }
    return this.getRate(id);
  }

  public async deleteRate(id: number) {
    await this.getRate(id);
    await this.rateModel().query().deleteById(id);
    return { id, deleted: true };
  }

  /* ---------------------------------- trips -------------------------------- */

  /** Deduction of a business trip in cents at the rate in force, or null (personal / no rate). */
  private tripDeduction(t: ObTrip, rates: MileageRateRow[]) {
    if (t.purposeType !== 'business') return null;
    const rate = rateInForce(rates, t.tripDate);
    if (!rate) return null;
    return tripDeductionCents(
      parseScaled(String(t.miles), 2)!,
      parseScaled(String(rate.ratePerMile), 4)!,
    );
  }

  private serializeTrip(
    t: ObTrip,
    rates: MileageRateRow[],
    vehicles: Map<number, string>,
    customers: Map<number, string>,
    charge: ObBillableCharge | undefined,
    billableRateSet: boolean,
  ) {
    const cents = this.tripDeduction(t, rates);
    return {
      id: t.id,
      tripDate: day(t.tripDate),
      vehicleId: t.vehicleId,
      vehicleName: vehicles.get(t.vehicleId) ?? null,
      miles: scaledToNumber(parseScaled(String(t.miles), 2)!, 2),
      purposeType: t.purposeType,
      purpose: t.purpose ?? null,
      startPlace: t.startPlace ?? null,
      endPlace: t.endPlace ?? null,
      customerId: t.customerId ?? null,
      customerName: t.customerId ? (customers.get(t.customerId) ?? null) : null,
      billable: Boolean(t.billable),
      deduction: cents === null ? null : scaledToNumber(cents, 2),
      // M7-3d-c: billing state, read from the trip's M7-3b charge.
      billingStatus: tripBillingStatus(t as any, charge, billableRateSet),
      billableChargeId: charge?.id ?? null,
      billableAmount: charge ? Number(charge.costAmount) : null,
      invoiceId:
        charge?.status === 'billed' ? (charge.invoiceId ?? null) : null,
      userId: t.userId ?? null,
      createdAt: t.createdAt ?? null,
    };
  }

  private async names(trips: ObTrip[]) {
    const vehicleIds = [...new Set(trips.map((t) => t.vehicleId))];
    const customerIds = [
      ...new Set(trips.map((t) => t.customerId).filter(Boolean)),
    ] as number[];
    const vehicles = vehicleIds.length
      ? await this.vehicleModel().query().whereIn('id', vehicleIds)
      : [];
    const customers = customerIds.length
      ? await this.customerModel().query().whereIn('id', customerIds)
      : [];
    return {
      vehicles: new Map(vehicles.map((v) => [v.id, v.name])),
      customers: new Map(
        customers.map((c: any) => [c.id, c.displayName as string]),
      ),
    };
  }

  private async tripCharges(ids: number[], trx?: Knex.Transaction) {
    if (!ids.length) return [] as ObBillableCharge[];
    const q = this.billableCharges
      .charges()
      .query(trx)
      .where('source_type', TRIP_SOURCE_TYPE)
      .whereIn('source_id', ids)
      .orderBy('id');
    return trx ? q.forUpdate() : q;
  }

  private async serializeTrips(trips: ObTrip[]) {
    const [rates, names, charges, rate] = await Promise.all([
      this.allRates(),
      this.names(trips),
      this.tripCharges(trips.map((t) => t.id)),
      this.billableRate(),
    ]);
    const byTrip = new Map(charges.map((c) => [Number(c.sourceId), c]));
    return trips.map((t) =>
      this.serializeTrip(
        t,
        rates,
        names.vehicles,
        names.customers,
        byTrip.get(t.id),
        rate !== null,
      ),
    );
  }

  /* --------------------------- billable trips (3d-c) ----------------------- */

  /** The billable mileage rate in ten-thousandths, or null when none is set. */
  private async billableRate(trx?: Knex.Transaction): Promise<bigint | null> {
    const store = await this.settingsStore(trx);
    const rate = parseScaled(
      String(
        store.get({
          group: MILEAGE_SETTINGS_GROUP,
          key: 'billable_rate_per_mile',
        }) ?? '',
      ),
      4,
    );
    return rate && rate > 0n ? rate : null;
  }

  private async baseCurrency(): Promise<string> {
    const meta = await this.tenancyContext.getTenantMetadata();
    return (meta as any)?.baseCurrency || 'USD';
  }

  /** Brings the unbilled charges of these trips in line with them (null trip = deleted). */
  private async syncTripCharges(
    trips: Array<{ id: number; trip: ObTrip | null }>,
    trx: Knex.Transaction,
    existing: ObBillableCharge[],
  ) {
    const [rate, currency] = await Promise.all([
      this.billableRate(trx),
      this.baseCurrency(),
    ]);
    const desired = new Map<number, DesiredCharge | null>();
    for (const { id, trip } of trips) {
      desired.set(
        id,
        trip ? desiredTripCharge(trip as any, rate, currency) : null,
      );
    }
    await this.billableCharges.syncCharges(
      TRIP_SOURCE_TYPE,
      desired,
      trx,
      existing,
    );
  }

  /**
   * Re-prices every unbilled trip charge at the current billable rate, creates missing ones
   * and removes those no longer wanted (rate cleared). Billed charges keep their cost.
   */
  public async resyncAllTripCharges(outerTrx?: Knex.Transaction) {
    await this.uow.withTransaction(async (trx) => {
      const existing = await this.billableCharges
        .charges()
        .query(trx)
        .where('source_type', TRIP_SOURCE_TYPE)
        .orderBy('id')
        .forUpdate();
      const trips = await this.tripModel()
        .query(trx)
        .where('billable', true)
        .orderBy('id');
      const ids = new Set<number>([
        ...trips.map((t) => t.id),
        ...existing.map((c) => Number(c.sourceId)),
      ]);
      const byId = new Map(trips.map((t) => [t.id, t]));
      await this.syncTripCharges(
        [...ids].map((id) => ({ id, trip: byId.get(id) ?? null })),
        trx,
        existing,
      );
    }, outerTrx);
  }

  /**
   * A billed trip charge returned to unbilled (invoice void, delete, or the line taken off an
   * edited invoice) follows the current billable rate again, like every unbilled trip charge;
   * it is removed when the rate is cleared or the trip is no longer billable. Runs in the
   * release transaction. The charge rows are already locked by the release; the trip row is
   * read without a lock (trip writes lock the trip first, then the charge).
   */
  @OnEvent(OB_BILLABLE_CHARGES_RELEASED, { suppressErrors: false })
  public async onBillableChargesReleased({
    charges,
    trx,
  }: ObBillableChargesReleasedPayload) {
    const ids = [
      ...new Set(
        charges
          .filter((c) => c.sourceType === TRIP_SOURCE_TYPE)
          .map((c) => Number(c.sourceId)),
      ),
    ];
    if (!ids.length) return;
    const [trips, existing] = await Promise.all([
      this.tripModel().query(trx).whereIn('id', ids),
      this.tripCharges(ids, trx),
    ]);
    const byId = new Map(trips.map((t) => [Number(t.id), t]));
    await this.syncTripCharges(
      ids.map((id) => ({ id, trip: byId.get(id) ?? null })),
      trx,
      existing,
    );
  }

  public async listTrips(q: TripsQueryDto) {
    const page = q.page || 1;
    const pageSize = q.pageSize || 100;
    const filters = parseTripColumnFilters(q.columnFilters);
    const trips = () =>
      this.tripModel()
        .query()
        .onBuild((b) => {
          if (q.fromDate) b.where('trip_date', '>=', day(q.fromDate));
          if (q.toDate) b.where('trip_date', '<=', day(q.toDate));
          if (q.vehicleId) b.where('vehicle_id', q.vehicleId);
          if (q.purposeType) b.where('purpose_type', q.purposeType);
          if (q.customerId) b.where('customer_id', q.customerId);
        })
        .orderBy('trip_date', 'desc')
        .orderBy('id', 'desc');
    // A column sort or filter covers every trip, so the page is cut after it, not by the database.
    if (q.sort || filters.length) {
      const all = viewTrips(await this.serializeTrips(await trips()), {
        filters,
        sort: q.sort,
        direction: q.direction,
      });
      return {
        data: all.slice((page - 1) * pageSize, page * pageSize),
        pagination: { page, pageSize, total: all.length },
      };
    }
    const result = await trips().page(page - 1, pageSize);
    return {
      data: await this.serializeTrips(result.results),
      pagination: { page, pageSize, total: result.total },
    };
  }

  public async findTripOrFail(id: number) {
    const t = await this.tripModel().query().findById(id);
    if (!t) throw mileageError(MileageError.TRIP_NOT_FOUND);
    return t;
  }

  public async getTrip(id: number) {
    const [one] = await this.serializeTrips([await this.findTripOrFail(id)]);
    return one;
  }

  private async tripValues(dto: TripDto, current?: ObTrip) {
    const milesCenti = parseMiles(dto.miles);
    const billable = Boolean(dto.billable);
    const customerId = dto.customerId || null;
    assertTripBillingRules({
      purposeType: dto.purposeType,
      billable,
      customerId,
    });
    const vehicle = await this.vehicleModel().query().findById(dto.vehicleId);
    if (!vehicle) throw mileageError(MileageError.VEHICLE_NOT_FOUND);
    // An inactive vehicle takes no new trips; a trip already on it can still be corrected.
    const keepsVehicle =
      current && Number(current.vehicleId) === Number(vehicle.id);
    if (!vehicle.active && !keepsVehicle) {
      throw mileageError(MileageError.VEHICLE_INACTIVE);
    }
    if (customerId) {
      const customer = await this.customerModel().query().findById(customerId);
      if (!customer) throw mileageError(MileageError.TRIP_CUSTOMER_NOT_FOUND);
    }
    return {
      tripDate: day(dto.tripDate),
      vehicleId: vehicle.id,
      miles: formatScaled(milesCenti, 2),
      purposeType: dto.purposeType,
      purpose: textOrNull(dto.purpose),
      startPlace: textOrNull(dto.startPlace),
      endPlace: textOrNull(dto.endPlace),
      customerId,
      billable,
    };
  }

  public async createTrip(dto: TripDto) {
    const values = await this.tripValues(dto);
    const id = await this.uow.withTransaction(async (trx) => {
      const t = await this.tripModel()
        .query(trx)
        .insert({ ...values, userId: this.cls.get('userId') ?? null } as any);
      await this.syncTripCharges([{ id: t.id, trip: t }], trx, []);
      return t.id;
    });
    return this.getTrip(id);
  }

  /** Locks the trip, then its charge (the order every trip write uses). */
  private async lockTrip(id: number, trx: Knex.Transaction) {
    const row = await this.tripModel().query(trx).findById(id).forUpdate();
    if (!row) throw mileageError(MileageError.TRIP_NOT_FOUND);
    const charges = await this.tripCharges([id], trx);
    const billed = charges.find((c) => c.status === 'billed') ?? null;
    return { row, charges, billed };
  }

  public async editTrip(id: number, dto: TripDto) {
    const current = await this.findTripOrFail(id);
    const values = await this.tripValues(dto, current);
    await this.uow.withTransaction(async (trx) => {
      const { row, charges, billed } = await this.lockTrip(id, trx);
      if (billed) {
        // A billed trip keeps everything the invoice line was priced from.
        const fields = tripBilledChanges(row as any, values as any);
        if (fields.length) {
          throw mileageError(MileageError.TRIP_BILLED, {
            fields,
            invoiceId: billed.invoiceId ?? null,
          });
        }
      }
      const next = await this.tripModel()
        .query(trx)
        .patchAndFetchById(id, values as any);
      if (!billed) {
        await this.syncTripCharges([{ id, trip: next }], trx, charges);
      }
    });
    return this.getTrip(id);
  }

  public async deleteTrip(id: number) {
    await this.findTripOrFail(id);
    await this.uow.withTransaction(async (trx) => {
      const { charges, billed } = await this.lockTrip(id, trx);
      if (billed) {
        throw mileageError(MileageError.TRIP_BILLED, {
          fields: [],
          invoiceId: billed.invoiceId ?? null,
        });
      }
      await this.syncTripCharges([{ id, trip: null }], trx, charges);
      await this.tripModel().query(trx).deleteById(id);
    });
    return { id, deleted: true };
  }

  /* --------------------------------- report -------------------------------- */

  /**
   * Mileage deduction: per vehicle, business and personal miles and the deduction
   * (business miles × the rate in force on each trip date, rounded per trip).
   * Refuses with MILEAGE_RATE_MISSING (naming the dates) when a business trip has no rate.
   */
  public async deductionReport(q: MileageDeductionQueryDto) {
    const fromDate = day(q.fromDate)!;
    const toDate = day(q.toDate)!;
    if (toDate < fromDate)
      throw mileageError(MileageError.MILEAGE_DATES_INVALID);
    const trips = await this.tripModel()
      .query()
      .where('trip_date', '>=', fromDate)
      .where('trip_date', '<=', toDate)
      .onBuild((b) => {
        if (q.vehicleId) b.where('vehicle_id', q.vehicleId);
      })
      .orderBy('trip_date')
      .orderBy('id');
    const rates = await this.allRates();
    const missing = datesWithoutRate(rates, trips);
    if (missing.length) {
      throw mileageError(MileageError.MILEAGE_RATE_MISSING, {
        dates: missing,
      });
    }
    const { vehicles: vehicleNames } = await this.names(trips);

    interface Group {
      vehicleId: number;
      business: bigint;
      personal: bigint;
      deduction: bigint;
      rows: any[];
    }
    const groups = new Map<number, Group>();
    const total = { business: 0n, personal: 0n, deduction: 0n };
    for (const t of trips) {
      const g =
        groups.get(t.vehicleId) ??
        ({
          vehicleId: t.vehicleId,
          business: 0n,
          personal: 0n,
          deduction: 0n,
          rows: [],
        } as Group);
      groups.set(t.vehicleId, g);
      const miles = parseScaled(String(t.miles), 2)!;
      const business = t.purposeType === 'business';
      const rate = business ? rateInForce(rates, t.tripDate) : null;
      const cents = business
        ? tripDeductionCents(miles, parseScaled(String(rate!.ratePerMile), 4)!)
        : 0n;
      if (business) {
        g.business += miles;
        total.business += miles;
      } else {
        g.personal += miles;
        total.personal += miles;
      }
      g.deduction += cents;
      total.deduction += cents;
      g.rows.push({
        tripId: t.id,
        tripDate: isoDate(t.tripDate),
        purposeType: t.purposeType,
        purpose: t.purpose ?? null,
        customerId: t.customerId ?? null,
        miles: scaledToNumber(miles, 2),
        ratePerMile: rate
          ? scaledToNumber(parseScaled(String(rate.ratePerMile), 4)!, 4)
          : null,
        deduction: scaledToNumber(cents, 2),
      });
    }
    return {
      fromDate,
      toDate,
      rounding: 'per_trip_half_up',
      vehicles: [...groups.values()]
        .map((g) => ({
          vehicleId: g.vehicleId,
          vehicleName: vehicleNames.get(g.vehicleId) ?? null,
          businessMiles: scaledToNumber(g.business, 2),
          personalMiles: scaledToNumber(g.personal, 2),
          deduction: scaledToNumber(g.deduction, 2),
          rows: g.rows,
        }))
        .sort((a, b) =>
          String(a.vehicleName).localeCompare(String(b.vehicleName)),
        ),
      total: {
        businessMiles: scaledToNumber(total.business, 2),
        personalMiles: scaledToNumber(total.personal, 2),
        deduction: scaledToNumber(total.deduction, 2),
      },
    };
  }

  /* -------------------------------- settings ------------------------------- */

  public async getSettings() {
    const store = await this.settingsStore();
    const get = (key: string) =>
      store.get({ group: MILEAGE_SETTINGS_GROUP, key });
    const rate = parseScaled(String(get('billable_rate_per_mile') ?? ''), 4);
    const account = Number(get('billable_income_account_id'));
    return {
      billableRatePerMile: rate === null ? null : scaledToNumber(rate, 4),
      // Empty: billed trips credit the M7-3b billable income account (3d-c).
      billableIncomeAccountId:
        Number.isInteger(account) && account > 0 ? account : null,
    };
  }

  public async editSettings(dto: MileageSettingsDto) {
    const store = await this.settingsStore();
    const set = (key: string, value: unknown) =>
      store.set({ group: MILEAGE_SETTINGS_GROUP, key, value });
    if (dto.billableRatePerMile !== undefined) {
      if (dto.billableRatePerMile === null || dto.billableRatePerMile === '') {
        set('billable_rate_per_mile', '');
      } else {
        // Same rule as a standard rate: more than 0, at most 4 dp, fits DECIMAL(13,4).
        const rate = parseRate(dto.billableRatePerMile);
        set('billable_rate_per_mile', formatScaled(rate, 4));
      }
    }
    if (dto.billableIncomeAccountId !== undefined) {
      if (dto.billableIncomeAccountId === null) {
        set('billable_income_account_id', '');
      } else {
        const account = await this.accountModel()
          .query()
          .findById(dto.billableIncomeAccountId);
        assertMileageIncomeAccount(account);
        set('billable_income_account_id', dto.billableIncomeAccountId);
      }
    }
    // M7-3d-c: unbilled trip charges follow the billable rate (cost is frozen once billed).
    // The setting and the re-priced charges commit together.
    await this.uow.withTransaction(async (trx) => {
      await store.save(trx);
      if (dto.billableRatePerMile !== undefined) {
        await this.resyncAllTripCharges(trx);
      }
    });
    return this.getSettings();
  }
}
