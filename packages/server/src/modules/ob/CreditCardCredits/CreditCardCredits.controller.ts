import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CashflowAction } from '@/modules/BankingTransactions/types/BankingTransactions.types';
import { CreditCardCreditsService } from './CreditCardCredits.service';
import {
  CreateCreditCardCreditDto,
  GetCreditCardCreditsQueryDto,
  VoidCreditCardCreditDto,
} from './dtos/CreditCardCredit.dto';

/** Evenbooks M8 P2: credit card credits (a refund onto a credit card). */
@Controller('ob/credit-card-credits')
@ApiTags('Evenbooks - Credit card credits')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObCreditCardCreditsController {
  constructor(private readonly credits: CreditCardCreditsService) {}

  @Get()
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  getCredits(@Query() query: GetCreditCardCreditsQueryDto) {
    return this.credits.getCredits(query);
  }

  @Get(':id')
  @RequirePermission(CashflowAction.View, AbilitySubject.Cashflow)
  getCredit(@Param('id', ParseIntPipe) id: number) {
    return this.credits.getCredit(id);
  }

  @Post()
  @RequirePermission(CashflowAction.Create, AbilitySubject.Cashflow)
  @ApiOperation({ summary: 'Create and post a credit card credit.' })
  createCredit(@Body() dto: CreateCreditCardCreditDto) {
    return this.credits.createCredit(dto);
  }

  @Post(':id/void')
  @RequirePermission(CashflowAction.Delete, AbilitySubject.Cashflow)
  @ApiOperation({ summary: 'Void a credit card credit (reversing entries).' })
  voidCredit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VoidCreditCardCreditDto,
  ) {
    return this.credits.voidCredit(id, dto);
  }

  @Delete(':id')
  @RequirePermission(CashflowAction.Delete, AbilitySubject.Cashflow)
  @ApiOperation({ summary: 'Delete (void and hide) a credit card credit.' })
  deleteCredit(@Param('id', ParseIntPipe) id: number) {
    return this.credits.deleteCredit(id);
  }
}
