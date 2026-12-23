import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { BillAction } from '@/modules/Bills/Bills.types';
import { BillApprovalsService } from './BillApprovals.service';
import { BillApprovalsSettingsService } from './BillApprovalsSettings.service';
import {
  BillApprovalNoteDto,
  ListBillApprovalsQueryDto,
  RejectBillDto,
  UpdateBillApprovalSettingsDto,
} from './dtos/BillApprovals.dto';

/** Evenbooks M7.4b: bill approval settings and the approvals queue. */
@Controller('ob/bill-approvals')
@ApiTags('Evenbooks - Bill approvals')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObBillApprovalsController {
  constructor(
    private readonly settings: BillApprovalsSettingsService,
    private readonly approvals: BillApprovalsService,
  ) {}

  @Get('settings')
  @RequirePermission(BillAction.View, AbilitySubject.Bill)
  @ApiOperation({
    summary: 'Bill approval settings (on/off, threshold, self-approval).',
    operationId: 'obBillApprovalsGetSettings',
  })
  getSettings() {
    return this.settings.stored();
  }

  @Put('settings')
  @RequirePermission(
    PreferencesAction.ManageAccountingSettings,
    AbilitySubject.Preferences,
  )
  @ApiOperation({
    summary: 'Update bill approval settings.',
    operationId: 'obBillApprovalsUpdateSettings',
  })
  updateSettings(@Body() dto: UpdateBillApprovalSettingsDto) {
    return this.settings.update(dto);
  }

  @Get()
  @RequirePermission(BillAction.View, AbilitySubject.Bill)
  @ApiOperation({
    summary: 'The current approval state of each bill that has one.',
    operationId: 'obBillApprovalsList',
  })
  list(@Query() query: ListBillApprovalsQueryDto) {
    return this.approvals.list(query.status);
  }
}

/** Evenbooks M7.4b: per-bill approval actions. */
@Controller('ob/bills')
@ApiTags('Evenbooks - Bill approvals')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObBillApprovalActionsController {
  constructor(private readonly approvals: BillApprovalsService) {}

  @Get(':id/approvals')
  @RequirePermission(BillAction.View, AbilitySubject.Bill)
  @ApiOperation({
    summary: 'Approval state and history of a bill.',
    operationId: 'obBillApprovalsHistory',
  })
  history(@Param('id', ParseIntPipe) id: number) {
    return this.approvals.history(id);
  }

  @Post(':id/submit-for-approval')
  @HttpCode(200)
  @RequirePermission(BillAction.Edit, AbilitySubject.Bill)
  @ApiOperation({
    summary: 'Submit a draft bill for approval.',
    operationId: 'obBillApprovalsSubmit',
  })
  submit(@Param('id', ParseIntPipe) id: number) {
    return this.approvals.submit(id);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @RequirePermission(BillAction.Approve, AbilitySubject.Bill)
  @ApiOperation({
    summary: 'Approve a pending bill and post it.',
    operationId: 'obBillApprovalsApprove',
  })
  approve(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: BillApprovalNoteDto,
  ) {
    return this.approvals.approve(id, dto?.note);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @RequirePermission(BillAction.Approve, AbilitySubject.Bill)
  @ApiOperation({
    summary: 'Reject a pending bill (it stays an editable draft).',
    operationId: 'obBillApprovalsReject',
  })
  reject(@Param('id', ParseIntPipe) id: number, @Body() dto: RejectBillDto) {
    return this.approvals.reject(id, dto.note);
  }

  @Post(':id/withdraw')
  @HttpCode(200)
  @RequirePermission(BillAction.Edit, AbilitySubject.Bill)
  @ApiOperation({
    summary: 'Withdraw a bill from approval.',
    operationId: 'obBillApprovalsWithdraw',
  })
  withdraw(@Param('id', ParseIntPipe) id: number) {
    return this.approvals.withdraw(id);
  }
}
