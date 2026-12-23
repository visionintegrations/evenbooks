import { Controller, Get, Query, Req, UseGuards } from '@nestjs/common';
import type { Request } from 'express';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { GetAuditLogsQueryDto } from './dtos/GetAuditLogsQuery.dto';
import { GetAuditLogsResponseDto } from './dtos/GetAuditLogsResponse.dto';
import { GetAuditLogFilterOptionsResponseDto } from './dtos/GetAuditLogFilterOptionsResponse.dto';
import { GetAuditLogsService } from './queries/GetAuditLogs.service';
import { GetAuditLogFilterOptionsService } from './queries/GetAuditLogFilterOptions.service';
import { maySeeSecurityEvents } from '@/modules/ob/AuditTrail/auditLogAccess';
import { AuditLogAction } from './types/AuditLogs.types';

@Controller('audit-logs')
@ApiTags('Audit logs')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class AuditLogsController {
  constructor(
    private readonly getAuditLogsService: GetAuditLogsService,
    private readonly getAuditLogFilterOptionsService: GetAuditLogFilterOptionsService,
  ) {}

  @Get('filter-options')
  @RequirePermission(AuditLogAction.View, AbilitySubject.AuditLog)
  @ApiOperation({
    summary: 'Distinct subject and action values for audit log filters.',
  })
  @ApiOkResponse({ type: GetAuditLogFilterOptionsResponseDto })
  getAuditLogFilterOptions(@Req() request: Request) {
    return this.getAuditLogFilterOptionsService.getFilterOptions(
      maySeeSecurityEvents(request),
    );
  }

  @Get()
  @RequirePermission(AuditLogAction.View, AbilitySubject.AuditLog)
  @ApiOperation({
    summary:
      'List the audit log of the company, newest first: changes to the books and, for administrators, sign-ins and security events.',
  })
  @ApiOkResponse({ type: GetAuditLogsResponseDto })
  getAuditLogs(@Query() query: GetAuditLogsQueryDto, @Req() request: Request) {
    return this.getAuditLogsService.getAuditLogs(
      query,
      maySeeSecurityEvents(request),
    );
  }
}
