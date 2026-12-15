import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { ApiOperation, ApiResponse, ApiTags } from '@nestjs/swagger';
import { RequireSubscriptionFeature } from '@/modules/Subscription/decorators/RequireSubscriptionFeature.decorator';
import { SubscriptionFeature } from '@/modules/Subscription/SubscriptionFeatures';
import { BatchesApplication } from './BatchesApplication';
import { BatchesFeatureGuard } from './BatchesFeatureGuard';
import { BatchResponseDto } from './dtos/BatchResponse.dto';
import { BulkSaveBatchesDto } from './dtos/BulkSaveBatches.dto';
import { CreateBatchDto } from './dtos/CreateBatch.dto';
import { EditBatchDto } from './dtos/EditBatch.dto';
import { GetBatchesQueryDto } from './dtos/GetBatchesQuery.dto';
import { GetAvailableBatchesQueryDto } from './dtos/GetAvailableBatchesQuery.dto';

import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
@Controller('batches')
@ApiTags('Batches')
@ApiCommonHeaders()
@RequireSubscriptionFeature(SubscriptionFeature.BatchTracking)
@UseGuards(BatchesFeatureGuard)
@UseGuards(AuthorizationGuard, PermissionGuard)
export class BatchesController {
  constructor(private readonly batchesApplication: BatchesApplication) {}

  @Get('/')
  @RequirePermission('View', AbilitySubject.Item)
  @ApiOperation({ summary: 'Retrieves the batches list' })
  public list(@Query() query: GetBatchesQueryDto) {
    return this.batchesApplication.list(query);
  }

  @Get('/available')
  @RequirePermission('View', AbilitySubject.Item)
  @ApiOperation({ summary: 'Retrieves the available batches of an item' })
  public available(@Query() query: GetAvailableBatchesQueryDto) {
    return this.batchesApplication.available(query.itemId, query.warehouseId);
  }

  @Get('/:id')
  @RequirePermission('View', AbilitySubject.Item)
  @ApiOperation({ summary: 'Retrieves the given batch' })
  public get(@Param('id', ParseIntPipe) id: number) {
    return this.batchesApplication.get(id);
  }

  @Post('/')
  @RequirePermission('Edit', AbilitySubject.Item)
  @ApiOperation({ summary: 'Creates a new batch' })
  public create(@Body() dto: CreateBatchDto) {
    return this.batchesApplication.create(dto);
  }

  @Put('/bulk')
  @RequirePermission('Edit', AbilitySubject.Item)
  @ApiOperation({ summary: 'Creates or updates multiple batches' })
  @ApiResponse({
    status: 200,
    description: 'The batches have been saved.',
    type: [BatchResponseDto],
  })
  public bulkSave(@Body() dto: BulkSaveBatchesDto) {
    return this.batchesApplication.bulkSave(dto);
  }

  @Put('/:id')
  @RequirePermission('Edit', AbilitySubject.Item)
  @ApiOperation({ summary: 'Updates the given batch' })
  public edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditBatchDto,
  ) {
    return this.batchesApplication.edit(id, dto);
  }

  @Delete('/:id')
  @RequirePermission('Edit', AbilitySubject.Item)
  @ApiOperation({ summary: 'Deletes the given batch' })
  public delete(@Param('id', ParseIntPipe) id: number) {
    return this.batchesApplication.delete(id);
  }
}
