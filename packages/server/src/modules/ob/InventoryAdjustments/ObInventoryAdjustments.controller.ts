import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { Knex } from 'knex';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { InventoryAdjustmentAction } from '@/modules/InventoryAdjutments/types/InventoryAdjustments.types';
import {
  Idempotent,
  IdempotencyTransaction,
} from '@/modules/Idempotency/Idempotency.decorator';
import { ObInventoryAdjustmentsService } from './ObInventoryAdjustments.service';
import { ObCreateInventoryAdjustmentDto } from './dtos/ObInventoryAdjustment.dto';

/** Evenbooks M8 P8: multi-line inventory quantity adjustment (design/m8-p8-inventory-styles.md). */
@Controller('ob/inventory-adjustments')
@ApiTags('Evenbooks - Inventory adjustments')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObInventoryAdjustmentsController {
  constructor(private readonly adjustments: ObInventoryAdjustmentsService) {}

  @Post()
  @Idempotent()
  @RequirePermission(
    InventoryAdjustmentAction.CREATE,
    AbilitySubject.InventoryAdjustment,
  )
  @ApiOperation({
    summary:
      'Adjust quantity on hand of several inventory products in one transaction (one posted engine adjustment per line).',
  })
  create(
    @Body() dto: ObCreateInventoryAdjustmentDto,
    @IdempotencyTransaction() trx?: Knex.Transaction,
  ) {
    return this.adjustments.create(dto, trx);
  }
}
