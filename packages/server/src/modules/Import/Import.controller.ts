import { FileInterceptor } from '@nestjs/platform-express';
import { defaultTo } from 'lodash';
import {
  Controller,
  Post,
  Get,
  Body,
  Param,
  Query,
  UseInterceptors,
  UploadedFile,
  HttpCode,
  Req,
  UseGuards,
} from '@nestjs/common';
import {
  ApiTags,
  ApiOperation,
  ApiResponse,
  ApiConsumes,
  ApiBody,
} from '@nestjs/swagger';
import { ImportResourceApplication } from './ImportResourceApplication';
import { uploadImportFileMulterOptions } from './ImportMulter.utils';
import { parseJsonSafe } from '@/utils/parse-json';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { ImportFileUploadResponseDto } from './ImportFileUploadResponse.dto';
import type { Ability } from '@casl/ability';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionCheckedInHandler } from '@/modules/ob/Permissions/PermissionCheckedInHandler.decorator';
import {
  assertResourceAbility,
  canManageAll,
} from '@/modules/ob/Permissions/ResourcePermissions';

type AbilityRequest = { ability?: Ability };

@Controller('import')
@ApiTags('Import')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard)
export class ImportController {
  constructor(private readonly importResourceApp: ImportResourceApplication) {}

  /**
   * Evenbooks: importing creates records, so the member needs the create
   * permission of the import's resource (administrators skip the lookup).
   */
  private async assertCanImport(req: AbilityRequest, importId: string) {
    if (canManageAll(req.ability)) return;
    const meta = await this.importResourceApp
      .importMeta(importId)
      .catch(() => null);
    assertResourceAbility(req.ability, 'Create', meta?.resource);
  }

  /**
   * Imports xlsx/csv to the given resource type.
   */
  @Post('/file')
  @PermissionCheckedInHandler()
  @HttpCode(200)
  @ApiOperation({ summary: 'Upload import file' })
  @ApiConsumes('multipart/form-data')
  @ApiBody({
    schema: {
      type: 'object',
      properties: {
        file: { type: 'string', format: 'binary' },
        resource: { type: 'string' },
        params: { type: 'string', description: 'Optional JSON-encoded params' },
      },
      required: ['file', 'resource'],
    },
  })
  @ApiResponse({
    status: 200,
    description: 'File uploaded successfully',
    type: ImportFileUploadResponseDto,
  })
  @UseInterceptors(FileInterceptor('file', uploadImportFileMulterOptions))
  async fileUpload(
    @Req() req: AbilityRequest,
    @UploadedFile() file: Express.Multer.File,
    @Body('resource') resource: string,
    @Body('params') rawParams?: string,
  ) {
    assertResourceAbility(req.ability, 'Create', resource);
    const params = defaultTo(parseJsonSafe(rawParams), {});

    return this.importResourceApp.import(resource, file.filename, params);
  }

  /**
   * Maps the columns of the imported file.
   */
  @Post('/:import_id/mapping')
  @PermissionCheckedInHandler()
  @HttpCode(200)
  @ApiOperation({ summary: 'Map import columns' })
  @ApiResponse({ status: 200, description: 'Mapping successful' })
  async mapping(
    @Req() req: AbilityRequest,
    @Param('import_id') importId: string,
    @Body('mapping')
    mapping: Array<{ group?: string; from: string; to: string }>,
  ) {
    await this.assertCanImport(req, importId);
    return this.importResourceApp.mapping(importId, mapping);
  }

  /**
   * Preview the imported file before actual importing.
   */
  @Get('/:import_id/preview')
  @PermissionCheckedInHandler()
  @HttpCode(200)
  @ApiOperation({ summary: 'Preview import data' })
  @ApiResponse({ status: 200, description: 'Preview data' })
  async preview(
    @Req() req: AbilityRequest,
    @Param('import_id') importId: string,
  ) {
    await this.assertCanImport(req, importId);
    return this.importResourceApp.preview(importId);
  }

  /**
   * Importing the imported file to the application storage.
   */
  @Post('/:import_id/import')
  @PermissionCheckedInHandler()
  @ApiOperation({ summary: 'Process import' })
  @ApiResponse({ status: 200, description: 'Import processed successfully' })
  async import(
    @Req() req: AbilityRequest,
    @Param('import_id') importId: string,
  ) {
    await this.assertCanImport(req, importId);
    return this.importResourceApp.process(importId);
  }

  /**
   * Retrieves the csv/xlsx sample sheet of the given resource name.
   */
  @Get('/sample')
  @PermissionCheckedInHandler()
  @ApiOperation({ summary: 'Get import sample' })
  @ApiResponse({
    status: 200,
    description: 'Sample sheet file (csv or xlsx)',
    content: {
      'application/octet-stream': {
        schema: { type: 'string', format: 'binary' },
      },
    },
  })
  async downloadImportSample(
    @Req() req: AbilityRequest,
    @Query('resource') resource: string,
    @Query('format') format?: 'csv' | 'xlsx',
  ) {
    assertResourceAbility(req.ability, 'Create', resource);
    return this.importResourceApp.sample(resource, format);
  }

  /**
   * Retrieves the import file meta.
   */
  @Get('/:import_id')
  @PermissionCheckedInHandler()
  @ApiOperation({ summary: 'Get import metadata' })
  @ApiResponse({ status: 200, description: 'Import metadata' })
  async getImportFileMeta(
    @Req() req: AbilityRequest,
    @Param('import_id') importId: string,
  ) {
    await this.assertCanImport(req, importId);
    return this.importResourceApp.importMeta(importId);
  }
}
