import { Injectable } from '@nestjs/common';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { getTodayDate } from '@/utils/recurrence';

/** Evenbooks B4: today's date in the organization's timezone. */
@Injectable()
export class RecurringClock {
  constructor(private readonly tenancyContext: TenancyContext) {}

  async today(): Promise<string> {
    const metadata = await this.tenancyContext.getTenantMetadata();
    return getTodayDate(metadata?.timezone);
  }
}
