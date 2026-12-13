import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { ObSearchController } from './ObSearch.controller';
import { ObSearchService } from './ObSearch.service';

/**
 * Evenbooks A6: global search. See docs/evenbooks/design/a6-search-integration.md.
 */
@Module({
  imports: [TenancyModule],
  controllers: [ObSearchController],
  providers: [ObSearchService],
  exports: [ObSearchService],
})
export class ObSearchModule {}
