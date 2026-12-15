import { Global, Module } from '@nestjs/common';
import { BranchesModule } from '@/modules/Branches/Branches.module';
import { WarehousesModule } from '@/modules/Warehouses/Warehouses.module';
import { PrimaryDimensionsService } from './PrimaryDimensions.service';
import { PrimaryDimensionsSubscriber } from './PrimaryDimensions.subscriber';

/**
 * Evenbooks: primary branch / warehouse defaults for documents and GL rows the engine builds itself.
 * Global so the bank feed, sales tax and estimates modules can use it without importing it.
 */
@Global()
@Module({
  imports: [BranchesModule, WarehousesModule],
  providers: [PrimaryDimensionsService, PrimaryDimensionsSubscriber],
  exports: [PrimaryDimensionsService],
})
export class ObPrimaryDimensionsModule {}
