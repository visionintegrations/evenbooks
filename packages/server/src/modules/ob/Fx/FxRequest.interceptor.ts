import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { from, Observable, switchMap } from 'rxjs';
import { FxRequestCheckService } from './FxRequestCheck.service';
import { matchFxRoute } from './fx-routes';

/** Evenbooks M8-FX: runs FxRequestCheckService on the requests listed in fx-routes.ts. */
@Injectable()
export class FxRequestInterceptor implements NestInterceptor {
  constructor(private readonly check: FxRequestCheckService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    if (context.getType() !== 'http') return next.handle();
    const req = context.switchToHttp().getRequest();
    const rule = matchFxRoute(req?.method, req?.route?.path ?? req?.path);
    if (!rule) return next.handle();
    return from(this.check.apply(rule, req.body, req.params)).pipe(
      switchMap(() => next.handle()),
    );
  }
}
