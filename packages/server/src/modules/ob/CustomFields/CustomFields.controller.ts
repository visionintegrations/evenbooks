import {
  Body,
  Controller,
  Get,
  Param,
  ParseIntPipe,
  Post,
  Put,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Ability } from '@casl/ability';
import type { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { CustomFieldsService } from './CustomFields.service';
import {
  CreateCustomFieldDto,
  EditCustomFieldDto,
  ListCustomFieldValuesQueryDto,
  PutCustomFieldValuesDto,
} from './dtos/CustomFields.dto';

type AbilityRequest = Request & { ability?: Ability };

/** Ability that lets a role define custom fields (admins have it through "manage all"). */
export const MANAGE_CUSTOM_FIELDS = 'manage-custom-fields';

/** Evenbooks M7.4a: custom field definitions (Gear > Custom fields). */
@Controller('ob/custom-fields')
@ApiTags('Evenbooks - Custom fields')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class CustomFieldsController {
  constructor(private readonly fields: CustomFieldsService) {}

  @Get()
  @ApiOperation({
    summary:
      'List custom fields with the record and form types each is used for.',
    operationId: 'ObCustomFields_list',
  })
  list() {
    return this.fields.list();
  }

  @Get(':id')
  @ApiOperation({
    summary: 'Get one custom field.',
    operationId: 'ObCustomFields_get',
  })
  get(@Param('id', ParseIntPipe) id: number) {
    return this.fields.getPresented(id);
  }

  @Post()
  @RequirePermission(MANAGE_CUSTOM_FIELDS, AbilitySubject.Preferences)
  @ApiOperation({
    summary: 'Add a custom field.',
    operationId: 'ObCustomFields_create',
  })
  create(@Body() dto: CreateCustomFieldDto) {
    return this.fields.create(dto);
  }

  @Put(':id')
  @RequirePermission(MANAGE_CUSTOM_FIELDS, AbilitySubject.Preferences)
  @ApiOperation({
    summary:
      'Edit a custom field (the data type is locked once a record has a value).',
    operationId: 'ObCustomFields_edit',
  })
  edit(@Param('id', ParseIntPipe) id: number, @Body() dto: EditCustomFieldDto) {
    return this.fields.edit(id, dto);
  }

  @Post(':id/deactivate')
  @RequirePermission(MANAGE_CUSTOM_FIELDS, AbilitySubject.Preferences)
  @ApiOperation({
    summary: 'Make a custom field inactive (values stay readable).',
    operationId: 'ObCustomFields_deactivate',
  })
  deactivate(@Param('id', ParseIntPipe) id: number) {
    return this.fields.deactivate(id);
  }

  @Post(':id/reactivate')
  @RequirePermission(MANAGE_CUSTOM_FIELDS, AbilitySubject.Preferences)
  @ApiOperation({
    summary: 'Make a custom field active again.',
    operationId: 'ObCustomFields_reactivate',
  })
  reactivate(@Param('id', ParseIntPipe) id: number) {
    return this.fields.reactivate(id);
  }
}

/** Evenbooks M7.4a: custom field values on records. Access follows the record type's own abilities. */
@Controller('ob/custom-field-values')
@ApiTags('Evenbooks - Custom fields')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class CustomFieldValuesController {
  constructor(private readonly fields: CustomFieldsService) {}

  @Get()
  @ApiOperation({
    summary: 'Values for many records of one type (list columns).',
    operationId: 'ObCustomFieldValues_list',
  })
  list(
    @Query() query: ListCustomFieldValuesQueryDto,
    @Req() req: AbilityRequest,
  ) {
    return this.fields.listValues(query.entityType, query.ids, req.ability);
  }

  @Get(':entityType/:entityId')
  @ApiOperation({
    summary: 'The custom fields and values shown on one record.',
    operationId: 'ObCustomFieldValues_get',
  })
  get(
    @Param('entityType') entityType: string,
    @Param('entityId', ParseIntPipe) entityId: number,
    @Req() req: AbilityRequest,
  ) {
    return this.fields.getValues(entityType, entityId, req.ability);
  }

  @Put(':entityType/:entityId')
  @ApiOperation({
    summary: 'Save custom field values on one record (blank clears a value).',
    operationId: 'ObCustomFieldValues_put',
  })
  put(
    @Param('entityType') entityType: string,
    @Param('entityId', ParseIntPipe) entityId: number,
    @Body() dto: PutCustomFieldValuesDto,
    @Req() req: AbilityRequest,
  ) {
    return this.fields.putValues(entityType, entityId, dto.values, req.ability);
  }
}
