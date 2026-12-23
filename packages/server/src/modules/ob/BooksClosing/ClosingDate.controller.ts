/**
 * Evenbooks (A1): "Close the books" endpoints.
 */
import { Body, Controller, Delete, Get, Put, UseGuards } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { ClosingDateService } from './ClosingDate.service';
import { SetClosingDateDto } from './ClosingDate.dto';

@Controller('closing-date')
@ApiTags('Closing Date')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ClosingDateController {
  constructor(private readonly closingDate: ClosingDateService) {}

  @Get()
  @ApiOperation({ summary: 'Get the closing date (close the books) settings.' })
  async get() {
    return { data: await this.closingDate.getClosingDate() };
  }

  @Put()
  @RequirePermission(
    PreferencesAction.ManageClosingDate,
    AbilitySubject.Preferences,
  )
  @ApiOperation({
    summary:
      'Set the closing date. Writes dated on or before it need a warning acknowledgement or the password.',
  })
  async set(@Body() dto: SetClosingDateDto) {
    return { data: await this.closingDate.setClosingDate(dto) };
  }

  @Delete()
  @RequirePermission(
    PreferencesAction.ManageClosingDate,
    AbilitySubject.Preferences,
  )
  @ApiOperation({ summary: 'Clear the closing date.' })
  async clear() {
    return { data: await this.closingDate.clearClosingDate() };
  }
}
