import { Injectable } from '@nestjs/common';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { getTodayDate } from '@/utils/recurrence';
import { monthFromName } from '@/modules/ob/YearEnd/FiscalYear';

/** Evenbooks M7.4e: today in the organization's timezone, and its fiscal year start month. */
@Injectable()
export class ReportScheduleClock {
  constructor(private readonly tenancyContext: TenancyContext) {}

  async today(): Promise<string> {
    const metadata = await this.tenancyContext.getTenantMetadata();
    return getTodayDate(metadata?.timezone);
  }

  async fiscalStartMonth(): Promise<number> {
    const metadata = await this.tenancyContext.getTenantMetadata();
    return monthFromName(metadata?.fiscalYear);
  }
}
