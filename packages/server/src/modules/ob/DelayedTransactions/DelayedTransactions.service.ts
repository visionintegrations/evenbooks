import { Inject, Injectable } from '@nestjs/common';
import * as moment from 'moment';
import { ClsService } from 'nestjs-cls';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { UnitOfWork } from '@/modules/Tenancy/TenancyDB/UnitOfWork.service';
import { Customer } from '@/modules/Customers/models/Customer';
import { Item } from '@/modules/Items/models/Item';
import { ObDelayedTransaction } from './models/ObDelayedTransaction.model';
import { ObDelayedTransactionLine } from './models/ObDelayedTransactionLine.model';
import {
  DelayedError,
  delayedError,
  ItemInfo,
  linesTotal,
  normaliseDelayedLines,
} from './DelayedTransactions.utils';
import {
  DelayedTransactionDto,
  GetDelayedTransactionsQueryDto,
} from './dtos/DelayedTransaction.dto';
import { Knex } from 'knex';

/** Evenbooks B3: delayed charges and delayed credits (non-posting; no GL rows). */
@Injectable()
export class DelayedTransactionsService {
  constructor(
    private readonly uow: UnitOfWork,
    private readonly cls: ClsService,

    @Inject(ObDelayedTransaction.name)
    private readonly docModel: TenantModelProxy<typeof ObDelayedTransaction>,

    @Inject(ObDelayedTransactionLine.name)
    private readonly lineModel: TenantModelProxy<
      typeof ObDelayedTransactionLine
    >,

    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,

    @Inject(Item.name)
    private readonly itemModel: TenantModelProxy<typeof Item>,
  ) {}

  private serialize(doc: ObDelayedTransaction) {
    return {
      id: doc.id,
      type: doc.type,
      customerId: doc.customerId,
      transactionDate: moment(doc.transactionDate).format('YYYY-MM-DD'),
      transactionNo: doc.transactionNo ?? null,
      memo: doc.memo ?? null,
      total: Number(doc.total),
      currencyCode: doc.currencyCode,
      status: doc.status,
      invoiceId: doc.invoiceId ?? null,
      closedAt: doc.closedAt ?? null,
      lines: (doc.lines || [])
        .sort((a, b) => a.index - b.index)
        .map((l) => ({
          id: l.id,
          index: l.index,
          itemId: l.itemId ?? null,
          description: l.description ?? null,
          quantity: Number(l.quantity),
          rate: Number(l.rate),
          amount: Number(l.amount),
        })),
    };
  }

  public async getList(query: GetDelayedTransactionsQueryDto) {
    const page = query.page || 1;
    const pageSize = query.pageSize || 50;
    const status = query.status || 'all';
    const result = await this.docModel()
      .query()
      .onBuild((q) => {
        if (query.customerId) q.where('customer_id', query.customerId);
        if (query.type) q.where('type', query.type);
        if (status !== 'all') q.where('status', status);
      })
      .withGraphFetched('lines')
      .orderBy([
        { column: 'transaction_date', order: 'desc' },
        { column: 'id', order: 'desc' },
      ])
      .page(page - 1, pageSize);
    return {
      data: result.results.map((d) => this.serialize(d)),
      pagination: { page, pageSize, total: result.total },
    };
  }

  public async getOne(id: number) {
    const doc = await this.docModel()
      .query()
      .findById(id)
      .withGraphFetched('lines');
    if (!doc) throw delayedError(DelayedError.DELAYED_TRANSACTION_NOT_FOUND);
    return this.serialize(doc);
  }

  private async prepare(dto: DelayedTransactionDto, excludeId?: number) {
    const customer = await this.customerModel()
      .query()
      .findById(dto.customerId);
    if (!customer) throw delayedError(DelayedError.CUSTOMER_NOT_FOUND);
    const itemIds = [
      ...new Set(dto.lines.filter((l) => l.itemId).map((l) => l.itemId)),
    ];
    const items = itemIds.length
      ? await this.itemModel().query().whereIn('id', itemIds)
      : [];
    const itemMap = new Map<number, ItemInfo>(
      items.map((i) => [
        i.id,
        { id: i.id, type: i.type, sellable: Boolean(i.sellable) },
      ]),
    );
    const lines = normaliseDelayedLines(dto.type, dto.lines, itemMap);
    const transactionNo = (dto.transactionNo || '').trim() || null;
    if (transactionNo) {
      const taken = await this.docModel()
        .query()
        .where('type', dto.type)
        .where('transaction_no', transactionNo)
        .onBuild((q) => {
          if (excludeId) q.whereNot('id', excludeId);
        })
        .first();
      if (taken) throw delayedError(DelayedError.DELAYED_TRANSACTION_NO_EXISTS);
    }
    return {
      header: {
        type: dto.type,
        customerId: dto.customerId,
        transactionDate: moment(dto.transactionDate).format('YYYY-MM-DD'),
        transactionNo,
        memo: dto.memo ?? null,
        total: linesTotal(lines),
        currencyCode: customer.currencyCode,
      },
      lines,
    };
  }

  /** MariaDB: insert lines row by row (array inserts are PostgreSQL-only in Objection). */
  private async insertLines(
    docId: number,
    lines: ReturnType<typeof normaliseDelayedLines>,
    trx: Knex.Transaction,
  ) {
    for (const line of lines) {
      await this.lineModel()
        .query(trx)
        .insert({ ...line, delayedTransactionId: docId });
    }
  }

  public async create(dto: DelayedTransactionDto) {
    const { header, lines } = await this.prepare(dto);
    const id = await this.uow.withTransaction(async (trx) => {
      const doc = await this.docModel()
        .query(trx)
        .insert({
          ...header,
          status: 'open',
          userId: this.cls.get('userId') ?? null,
        });
      await this.insertLines(doc.id, lines, trx);
      return doc.id;
    });
    return this.getOne(id);
  }

  public async edit(id: number, dto: DelayedTransactionDto) {
    const { header, lines } = await this.prepare(dto, id);
    await this.uow.withTransaction(async (trx) => {
      const doc = await this.docModel().query(trx).findById(id).forUpdate();
      if (!doc) throw delayedError(DelayedError.DELAYED_TRANSACTION_NOT_FOUND);
      if (doc.status !== 'open') {
        throw delayedError(DelayedError.DELAYED_TRANSACTION_CLOSED);
      }
      await this.docModel().query(trx).patchAndFetchById(id, header);
      await this.lineModel()
        .query(trx)
        .where('delayed_transaction_id', id)
        .delete();
      await this.insertLines(id, lines, trx);
    });
    return this.getOne(id);
  }

  public async delete(id: number) {
    await this.uow.withTransaction(async (trx) => {
      const doc = await this.docModel().query(trx).findById(id).forUpdate();
      if (!doc) throw delayedError(DelayedError.DELAYED_TRANSACTION_NOT_FOUND);
      if (doc.status !== 'open') {
        throw delayedError(DelayedError.DELAYED_TRANSACTION_CLOSED);
      }
      await this.lineModel()
        .query(trx)
        .where('delayed_transaction_id', id)
        .delete();
      await this.docModel().query(trx).deleteById(id);
    });
    return { id, deleted: true };
  }
}
