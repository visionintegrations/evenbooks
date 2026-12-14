import { Injectable, Logger } from '@nestjs/common';
import { ContextIdFactory, ModuleRef } from '@nestjs/core';
import { EventEmitter2 } from '@nestjs/event-emitter';
import { ClassConstructor, plainToInstance } from 'class-transformer';
import { validate, ValidationError } from 'class-validator';
import { ClsService } from 'nestjs-cls';
import { ObRecurringTemplate } from './models/ObRecurringTemplate.model';
import { PendingRun, pendingRunStore } from './RecurringRun.context';
import { TxnCreator } from './RecurringGenerator.service';
import { RecurringRunsSubscriber } from './RecurringRuns.subscriber';
import {
  isDuplicateKey,
  OB_RECURRING_PREPARING,
  ObRecurringPreparingPayload,
  RecurringError,
  recurringError,
} from './RecurringTransactions.types';
import { TXN_ENGINE } from './TxnEngineBindings';

const flatten = (errors: ValidationError[], prefix = ''): string[] =>
  errors.flatMap((e) => {
    const path = prefix ? `${prefix}.${e.property}` : e.property;
    const own = Object.values(e.constraints ?? {}).map((m) => `${path}: ${m}`);
    return [...own, ...flatten(e.children ?? [], path)];
  });

/** Validates a payload as the engine's create DTO would on its own route (whitelist, transforms). */
export async function validatePayload<T extends object>(
  cls: ClassConstructor<T>,
  payload: Record<string, any>,
): Promise<T> {
  const dto = plainToInstance(cls, payload);
  const errors = await validate(dto, { whitelist: true });
  if (errors.length > 0) {
    throw recurringError(RecurringError.PAYLOAD_INVALID, {
      errors: flatten(errors),
    });
  }
  return dto;
}

/** Evenbooks B4: creates a template's transaction through the engine's own create command. */
@Injectable()
export class EngineTxnCreator implements TxnCreator {
  private readonly logger = new Logger(EngineTxnCreator.name);

  constructor(
    private readonly moduleRef: ModuleRef,
    private readonly cls: ClsService,
    private readonly runs: RecurringRunsSubscriber,
    private readonly events: EventEmitter2,
  ) {}

  async create(
    template: ObRecurringTemplate,
    payload: Record<string, any>,
    run: PendingRun,
  ): Promise<number> {
    const binding = TXN_ENGINE[template.txnType];
    const dto = await validatePayload(binding.dto, payload);
    await this.events.emitAsync(OB_RECURRING_PREPARING, {
      txnType: template.txnType,
      template,
      dto,
    } as ObRecurringPreparingPayload);
    const service = await this.moduleRef.resolve(
      binding.service,
      ContextIdFactory.create(),
      { strict: false },
    );
    const pending: PendingRun = { ...run };
    const record = await pendingRunStore.run(pending, () =>
      binding.create(service, dto, this.cls.get<number>('userId')),
    );
    if (pending.txnId) return pending.txnId;

    // The created event never reached the run subscriber (it throws, rolling back, when it gets the event
    // but cannot record it). The transaction is committed, so record its run now: otherwise the next scan
    // would generate this occurrence again.
    const txnId = Number(record?.id);
    this.logger.error(
      `Recurring template ${template.id}: ${template.txnType} ${txnId} committed without its run row; recording it now.`,
    );
    try {
      if (!txnId) throw new Error('The engine returned no id.');
      await this.runs.recordCommitted(pending, txnId);
    } catch (e) {
      throw recurringError(RecurringError.RUN_NOT_RECORDED, {
        txnType: template.txnType,
        txnId,
        duplicate: isDuplicateKey(e),
      });
    }
    return txnId;
  }
}
