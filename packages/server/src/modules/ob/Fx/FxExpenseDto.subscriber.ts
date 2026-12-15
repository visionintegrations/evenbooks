import { Injectable } from '@nestjs/common';
import { OnEvent } from '@nestjs/event-emitter';
import { events } from '@/common/events/events';
import { FxRequestCheckService } from './FxRequestCheck.service';

/**
 * Evenbooks M8-FX fx-3b: checks the expense DTO the expense service saves,
 * whatever built it (see FxRequestCheckService.checkExpenseDto).
 */
@Injectable()
export class FxExpenseDtoSubscriber {
  constructor(private readonly check: FxRequestCheckService) {}

  @OnEvent(events.expenses.onCreating, { suppressErrors: false })
  async onCreating({ expenseDTO }: { expenseDTO: unknown }) {
    await this.check.checkExpenseDto(expenseDTO);
  }

  @OnEvent(events.expenses.onEditing, { suppressErrors: false })
  async onEditing({ expenseDTO }: { expenseDTO: unknown }) {
    await this.check.checkExpenseDto(expenseDTO);
  }
}
