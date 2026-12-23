import {
  Body,
  Controller,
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
import { ReportsAction } from '@/modules/FinancialStatements/types/Report.types';
import { DimensionSettingsService } from './DimensionSettings.service';
import { ProfitLossByDimensionService } from './ProfitLossByDimension.service';
import { Dimension } from './Dimensions.constants';
import {
  CreateDimensionOptionDto,
  DimensionOptionsQueryDto,
  EditDimensionOptionDto,
  EditDimensionSettingsDto,
  ProfitLossByDimensionQueryDto,
} from './dtos/Dimensions.dto';

/** Evenbooks A2: "Track classes" / "Track locations" settings. */
@Controller('ob/dimensions')
@ApiTags('Evenbooks - Classes and locations')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class DimensionSettingsController {
  constructor(private readonly settings: DimensionSettingsService) {}

  @Get('settings')
  @ApiOperation({ summary: 'Class and location tracking settings.' })
  getSettings() {
    return this.settings.getSettings();
  }

  @Put('settings')
  @RequirePermission(
    PreferencesAction.ManageAccountingSettings,
    AbilitySubject.Preferences,
  )
  @ApiOperation({ summary: 'Turn class/location tracking on or off.' })
  editSettings(@Body() dto: EditDimensionSettingsDto) {
    return this.settings.editSettings(dto);
  }
}

// `name` prefixes the OpenAPI operationIds: both controllers come from this one class, so the default
// (`DimensionOptionsController_list`) would collide and break the generated SDK types.
const optionsController = (
  dimension: Dimension,
  path: string,
  name: string,
) => {
  @Controller(path)
  @ApiTags('Evenbooks - Classes and locations')
  @ApiCommonHeaders()
  @UseGuards(AuthorizationGuard, PermissionGuard)
  class DimensionOptionsController {
    constructor(readonly settings: DimensionSettingsService) {}

    @Get()
    @ApiOperation({ summary: `List ${path}.`, operationId: `${name}_list` })
    list(@Query() query: DimensionOptionsQueryDto) {
      return this.settings.getOptions(dimension, query.includeInactive);
    }

    @Post()
    @RequirePermission(
      PreferencesAction.ManageAccountingSettings,
      AbilitySubject.Preferences,
    )
    @ApiOperation({
      summary: `Add to ${path}.`,
      operationId: `${name}_create`,
    })
    create(@Body() dto: CreateDimensionOptionDto) {
      return this.settings.createOption(dimension, dto.name);
    }

    @Put(':id')
    @RequirePermission(
      PreferencesAction.ManageAccountingSettings,
      AbilitySubject.Preferences,
    )
    @ApiOperation({
      summary: `Rename or (de)activate one of ${path}.`,
      operationId: `${name}_edit`,
    })
    edit(
      @Param('id', ParseIntPipe) id: number,
      @Body() dto: EditDimensionOptionDto,
    ) {
      return this.settings.editOption(dimension, id, dto);
    }
  }
  return DimensionOptionsController;
};

export const ClassesController = optionsController(
  'class',
  'ob/classes',
  'ClassesController',
);
export const LocationsController = optionsController(
  'location',
  'ob/locations',
  'LocationsController',
);

/** Evenbooks A2: Profit and Loss by Class / Location. */
@Controller('ob/reports')
@ApiTags('Evenbooks - Classes and locations')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class DimensionReportsController {
  constructor(private readonly profitLoss: ProfitLossByDimensionService) {}

  @Get('profit-loss-by-dimension')
  @RequirePermission(ReportsAction.READ_PROFIT_LOSS, AbilitySubject.Report)
  @ApiOperation({ summary: 'Profit and Loss by Class or Location.' })
  profitLossByDimension(@Query() query: ProfitLossByDimensionQueryDto) {
    return this.profitLoss.report(query);
  }
}
