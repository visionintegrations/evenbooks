import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { ClsService } from 'nestjs-cls';
import { Observable } from 'rxjs';

@Injectable()
export class UserIpInterceptor implements NestInterceptor {
  constructor(private readonly cls: ClsService) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<any> {
    const request = context.switchToHttp().getRequest();
    // Evenbooks: `req.ip` honours the trusted proxy setting; the socket address
    // alone is the proxy's own when the server runs behind one.
    const userIp = request?.ip ?? request?.socket?.remoteAddress ?? null;
    this.cls.set('ip', userIp ? String(userIp).slice(0, 64) : null);

    return next.handle();
  }
}
