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
import { MileageService } from './Mileage.service';
import {
  ObMileageAction as A,
  ObMileageSubject as S,
} from './mileage.abilities';
import {
  MileageDeductionQueryDto,
  MileageRateDto,
  MileageSettingsDto,
  TripDto,
  TripsQueryDto,
  VehicleDto,
  VehiclesQueryDto,
} from './dtos/Mileage.dto';

const TAG = 'Evenbooks - Mileage';

/** Evenbooks M7-3d: vehicles that trips are logged against. */
@Controller('ob/vehicles')
@ApiTags(TAG)
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObVehiclesController {
  constructor(private readonly mileage: MileageService) {}

  @Get()
  @RequirePermission(A.View, S)
  @ApiOperation({ operationId: 'listObVehicles', summary: 'List vehicles.' })
  list(@Query() q: VehiclesQueryDto) {
    return this.mileage.listVehicles(q);
  }

  @Post()
  @RequirePermission(A.Manage, S)
  @ApiOperation({ operationId: 'createObVehicle', summary: 'Add a vehicle.' })
  create(@Body() dto: VehicleDto) {
    return this.mileage.createVehicle(dto);
  }

  @Get(':id')
  @RequirePermission(A.View, S)
  @ApiOperation({ operationId: 'getObVehicle', summary: 'A vehicle.' })
  getOne(@Param('id', ParseIntPipe) id: number) {
    return this.mileage.getVehicle(id);
  }

  @Put(':id')
  @RequirePermission(A.Manage, S)
  @ApiOperation({
    operationId: 'editObVehicle',
    summary: 'Edit a vehicle, or make it inactive.',
  })
  edit(@Param('id', ParseIntPipe) id: number, @Body() dto: VehicleDto) {
    return this.mileage.editVehicle(id, dto);
  }

  @Delete(':id')
  @RequirePermission(A.Manage, S)
  @ApiOperation({
    operationId: 'deleteObVehicle',
    summary: 'Delete a vehicle that has no trips.',
  })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.mileage.deleteVehicle(id);
  }
}

/** Evenbooks M7-3d: logged trips (they post nothing). */
@Controller('ob/trips')
@ApiTags(TAG)
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObTripsController {
  constructor(private readonly mileage: MileageService) {}

  @Get()
  @RequirePermission(A.View, S)
  @ApiOperation({
    operationId: 'listObTrips',
    summary:
      'List trips, newest first, with the deduction of each business trip.',
  })
  list(@Query() q: TripsQueryDto) {
    return this.mileage.listTrips(q);
  }

  @Post()
  @RequirePermission(A.Manage, S)
  @ApiOperation({ operationId: 'createObTrip', summary: 'Log a trip.' })
  create(@Body() dto: TripDto) {
    return this.mileage.createTrip(dto);
  }

  @Get(':id')
  @RequirePermission(A.View, S)
  @ApiOperation({ operationId: 'getObTrip', summary: 'A trip.' })
  getOne(@Param('id', ParseIntPipe) id: number) {
    return this.mileage.getTrip(id);
  }

  @Put(':id')
  @RequirePermission(A.Manage, S)
  @ApiOperation({ operationId: 'editObTrip', summary: 'Edit a trip.' })
  edit(@Param('id', ParseIntPipe) id: number, @Body() dto: TripDto) {
    return this.mileage.editTrip(id, dto);
  }

  @Delete(':id')
  @RequirePermission(A.Manage, S)
  @ApiOperation({ operationId: 'deleteObTrip', summary: 'Delete a trip.' })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.mileage.deleteTrip(id);
  }
}

/** Evenbooks M7-3d: standard mileage rates, each in force from a date. */
@Controller('ob/mileage-rates')
@ApiTags(TAG)
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObMileageRatesController {
  constructor(private readonly mileage: MileageService) {}

  @Get()
  @RequirePermission(A.View, S)
  @ApiOperation({
    operationId: 'listObMileageRates',
    summary: 'List mileage rates, latest start date first.',
  })
  list() {
    return this.mileage.listRates();
  }

  @Post()
  @RequirePermission(A.Manage, S)
  @ApiOperation({
    operationId: 'createObMileageRate',
    summary: 'Add a mileage rate in force from a date.',
  })
  create(@Body() dto: MileageRateDto) {
    return this.mileage.createRate(dto);
  }

  @Get(':id')
  @RequirePermission(A.View, S)
  @ApiOperation({ operationId: 'getObMileageRate', summary: 'A mileage rate.' })
  getOne(@Param('id', ParseIntPipe) id: number) {
    return this.mileage.getRate(id);
  }

  @Put(':id')
  @RequirePermission(A.Manage, S)
  @ApiOperation({
    operationId: 'editObMileageRate',
    summary: 'Edit a mileage rate.',
  })
  edit(@Param('id', ParseIntPipe) id: number, @Body() dto: MileageRateDto) {
    return this.mileage.editRate(id, dto);
  }

  @Delete(':id')
  @RequirePermission(A.Manage, S)
  @ApiOperation({
    operationId: 'deleteObMileageRate',
    summary: 'Delete a mileage rate.',
  })
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.mileage.deleteRate(id);
  }
}

/** Evenbooks M7-3d: mileage settings (group `ob_mileage`). */
@Controller('ob/mileage-settings')
@ApiTags(TAG)
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObMileageSettingsController {
  constructor(private readonly mileage: MileageService) {}

  @Get()
  @RequirePermission(A.View, S)
  @ApiOperation({
    operationId: 'getObMileageSettings',
    summary: 'Billable mileage rate and income account.',
  })
  get() {
    return this.mileage.getSettings();
  }

  @Put()
  @RequirePermission('manage-accounting-settings', 'Preferences')
  @ApiOperation({
    operationId: 'editObMileageSettings',
    summary: 'Edit the billable mileage rate and income account.',
  })
  edit(@Body() dto: MileageSettingsDto) {
    return this.mileage.editSettings(dto);
  }
}

/** Evenbooks M7-3d: the mileage deduction report. */
@Controller('ob/reports')
@ApiTags(TAG)
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObMileageReportsController {
  constructor(private readonly mileage: MileageService) {}

  @Get('mileage-deduction')
  @RequirePermission(A.View, S)
  @ApiOperation({
    operationId: 'getObMileageDeduction',
    summary:
      'Per vehicle: business and personal miles and the deduction at the rate in force on each trip date.',
  })
  deduction(@Query() q: MileageDeductionQueryDto) {
    return this.mileage.deductionReport(q);
  }
}
