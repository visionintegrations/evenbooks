import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { from, Observable, of, switchMap } from 'rxjs';
import { FxPaymentsService } from './FxPayments.service';
import { paymentGainLossRoute } from './fx-payment-gain-loss';

const pick = (body: any, camel: string, snake: string) =>
  body[snake] !== undefined ? body[snake] : body[camel];

/**
 * Evenbooks M8-FX slice 3: a saved customer / vendor payment (GET, create,
 * edit) also returns `realized_gain_loss` ({amount, currency_code} in home
 * currency, null when none) plus `exchange_rate` and `currency_code`. Keys
 * are written snake_case so they read the same before or after the
 * response serializer.
 */
@Injectable()
export class FxPaymentResponseInterceptor implements NestInterceptor {
  constructor(private readonly payments: FxPaymentsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest();
    const kind = paymentGainLossRoute(
      req?.method,
      req?.route?.path ?? req?.path,
    );
    if (!kind) return next.handle();
    return next.handle().pipe(
      switchMap((body: any) => {
        if (!body || typeof body !== 'object' || Array.isArray(body)) {
          return of(body);
        }
        const id = Number(
          Object.values(req?.params ?? {})[0] ?? body.id ?? body.data?.id,
        );
        if (!Number.isInteger(id) || id <= 0) return of(body);
        return from(
          this.payments.postedFor(kind, id).then((gainLoss) => ({
            ...body,
            exchange_rate: pick(body, 'exchangeRate', 'exchange_rate') ?? null,
            currency_code: pick(body, 'currencyCode', 'currency_code') ?? null,
            realized_gain_loss: gainLoss,
          })),
        );
      }),
    );
  }
}
