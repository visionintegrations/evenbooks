import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiQuery, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { AccountAction } from '@/modules/Accounts/Accounts.types';
import { AccountDetailTypesService } from './AccountDetailTypes.service';
import { AssignAccountDetailTypeDto } from './AssignAccountDetailType.dto';

@Controller('ob')
@ApiTags('Evenbooks: account detail types')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class AccountDetailTypesController {
  constructor(private readonly service: AccountDetailTypesService) {}

  @Get('account-detail-types')
  @RequirePermission(AccountAction.VIEW, AbilitySubject.Account)
  @ApiOperation({ summary: 'List QuickBooks-style account detail types.' })
  // The serialize interceptor camel-cases query keys, so clients send ?account_type=.
  @ApiQuery({ name: 'account_type', required: false, type: String })
  getCatalogue(@Query('accountType') accountType?: string) {
    return this.service.getCatalogue(accountType);
  }

  @Put('accounts/:id/detail-type')
  @RequirePermission(AccountAction.EDIT, AbilitySubject.Account)
  @ApiOperation({ summary: 'Assign a detail type to an existing account.' })
  assignDetailType(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: AssignAccountDetailTypeDto,
  ) {
    return this.service.assignDetailType(id, dto.detailType ?? null);
  }
}
