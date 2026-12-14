import { Body, Controller, Post, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CashflowAction } from '@/modules/BankingTransactions/types/BankingTransactions.types';
import { TransfersService } from './Transfers.service';
import { CreateTransferDto } from './dtos/Transfer.dto';

/** Evenbooks M8 P2: guarded Transfer / Pay down credit card (posts an engine cashflow transfer). */
@Controller('ob/transfers')
@ApiTags('Evenbooks - Transfers')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObTransfersController {
  constructor(private readonly transfers: TransfersService) {}

  @Post()
  @RequirePermission(CashflowAction.Create, AbilitySubject.Cashflow)
  @ApiOperation({
    summary:
      'Transfer between bank, cash and credit card accounts, or pay down a credit card.',
  })
  createTransfer(@Body() dto: CreateTransferDto) {
    return this.transfers.createTransfer(dto);
  }
}
