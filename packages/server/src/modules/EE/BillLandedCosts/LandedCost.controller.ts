import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiExtraModels,
  getSchemaPath,
} from '@nestjs/swagger';
import { AllocateBillLandedCostDto } from './dtos/AllocateBillLandedCost.dto';
import { AllocateLandedCostService } from './commands/AllocateLandedCost.service';
import { BillAllocatedLandedCostTransactions } from './commands/BillAllocatedLandedCostTransactions.service';
import { RevertAllocatedLandedCost } from './commands/RevertAllocatedLandedCost.service';
import { LandedCostTranasctions } from './commands/LandedCostTransactions.service';
import { LandedCostTransactionsQueryDto } from './dtos/LandedCostTransactionsQuery.dto';
import { BillLandedCostTransactionDto } from './dtos/BillLandedCostTransaction.dto';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { LandedCostFeatureGuard } from './LandedCostFeatureGuard';
import { RequireSubscriptionFeature } from '@/modules/Subscription/decorators/RequireSubscriptionFeature.decorator';
import { SubscriptionFeature } from '@/modules/Subscription/SubscriptionFeatures';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { BillAction } from '@/modules/Bills/Bills.types';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';

@ApiTags('Landed Cost')
@Controller('landed-cost')
@RequireSubscriptionFeature(SubscriptionFeature.LandedCost)
@UseGuards(LandedCostFeatureGuard)
@ApiExtraModels(BillLandedCostTransactionDto)
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class BillAllocateLandedCostController {
  constructor(
    private allocateLandedCost: AllocateLandedCostService,
    private billAllocatedCostTransactions: BillAllocatedLandedCostTransactions,
    private revertAllocatedLandedCost: RevertAllocatedLandedCost,
    private landedCostTransactions: LandedCostTranasctions,
  ) {}

  @Get('/transactions')
  @RequirePermission(BillAction.View, AbilitySubject.Bill)
  @ApiOperation({ summary: 'Get landed cost transactions' })
  @ApiResponse({
    status: 200,
    description: 'List of landed cost transactions.',
  })
  async getLandedCostTransactions(
    @Query() query: LandedCostTransactionsQueryDto,
  ) {
    const transactions =
      await this.landedCostTransactions.getLandedCostTransactions(query);

    return transactions;
  }

  @Post('/bills/:billId/allocate')
  @RequirePermission(BillAction.Edit, AbilitySubject.Bill)
  @ApiOperation({ summary: 'Allocate landed cost to bill items' })
  @ApiResponse({
    status: 201,
    description: 'Landed cost allocated successfully.',
  })
  public async calculateLandedCost(
    @Param('billId') billId: number,
    @Body() landedCostDTO: AllocateBillLandedCostDto,
  ) {
    const billLandedCost = await this.allocateLandedCost.allocateLandedCost(
      landedCostDTO,
      billId,
    );
    return {
      id: billLandedCost.id,
      message: 'The items cost are located successfully.',
    };
  }

  @Delete('/:allocatedLandedCostId')
  @RequirePermission(BillAction.Edit, AbilitySubject.Bill)
  @ApiOperation({ summary: 'Delete allocated landed cost' })
  @ApiResponse({
    status: 200,
    description: 'Allocated landed cost deleted successfully.',
  })
  public async deleteAllocatedLandedCost(
    @Param('allocatedLandedCostId') allocatedLandedCostId: number,
  ) {
    await this.revertAllocatedLandedCost.deleteAllocatedLandedCost(
      allocatedLandedCostId,
    );
    return {
      id: allocatedLandedCostId,
      message: 'The allocated landed cost are delete successfully.',
    };
  }

  @Get('/bills/:billId/transactions')
  @RequirePermission(BillAction.View, AbilitySubject.Bill)
  @ApiOperation({ summary: 'Get bill landed cost transactions' })
  @ApiResponse({
    status: 200,
    description: 'List of bill landed cost transactions.',
    schema: {
      type: 'object',
      properties: {
        billId: { type: 'number' },
        data: {
          type: 'array',
          items: { $ref: getSchemaPath(BillLandedCostTransactionDto) },
        },
      },
    },
  })
  async getBillLandedCostTransactions(@Param('billId') billId: number) {
    const data =
      await this.billAllocatedCostTransactions.getBillLandedCostTransactions(
        billId,
      );
    return {
      billId,
      data,
    };
  }
}
