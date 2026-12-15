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
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PreferencesAction } from '@/modules/Settings/Settings.types';
import { FxRatesService } from './FxRates.service';
import { FxSettingsService } from './FxSettings.service';
import {
  CreateExchangeRateDto,
  EditExchangeRateDto,
  ListExchangeRatesQueryDto,
} from './dtos/Fx.dto';

/** Evenbooks M8-FX: stored exchange rates. */
@Controller('ob/fx/rates')
@ApiTags('Evenbooks - Multi-currency')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObFxRatesController {
  constructor(private readonly rates: FxRatesService) {}

  @Get()
  @ApiOperation({
    summary: 'List stored exchange rates (newest first per currency).',
  })
  list(@Query() query: ListExchangeRatesQueryDto) {
    return this.rates.list(query);
  }

  @Post()
  @RequirePermission(PreferencesAction.Mutate, AbilitySubject.Preferences)
  @ApiOperation({ summary: 'Store a rate for a currency on a date.' })
  create(@Body() dto: CreateExchangeRateDto) {
    return this.rates.create(dto);
  }

  @Put(':id')
  @RequirePermission(PreferencesAction.Mutate, AbilitySubject.Preferences)
  @ApiOperation({ summary: 'Edit a stored rate.' })
  edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: EditExchangeRateDto,
  ) {
    return this.rates.edit(id, dto);
  }

  @Delete(':id')
  @RequirePermission(PreferencesAction.Mutate, AbilitySubject.Preferences)
  @ApiOperation({ summary: 'Delete a stored rate no transaction uses.' })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.rates.delete(id);
  }
}

/** Evenbooks M8-FX: the multi-currency switch. */
@Controller('ob/fx/settings')
@ApiTags('Evenbooks - Multi-currency')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObFxSettingsController {
  constructor(private readonly settings: FxSettingsService) {}

  @Get()
  @ApiOperation({ summary: 'Multi-currency switch and home currency.' })
  get() {
    return this.settings.get();
  }

  @Post('enable')
  @RequirePermission(PreferencesAction.Mutate, AbilitySubject.Preferences)
  @ApiOperation({ summary: 'Turn multi-currency on.' })
  enable() {
    return this.settings.enable();
  }

  @Post('disable')
  @RequirePermission(PreferencesAction.Mutate, AbilitySubject.Preferences)
  @ApiOperation({
    summary:
      'Turn multi-currency off (refused once foreign contacts or accounts exist).',
  })
  disable() {
    return this.settings.disable();
  }
}
