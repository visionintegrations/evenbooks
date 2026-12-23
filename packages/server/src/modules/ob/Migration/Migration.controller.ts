import {
  Body,
  Controller,
  ForbiddenException,
  HttpCode,
  Param,
  Post,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { memoryStorage } from 'multer';
import {
  ApiBody,
  ApiConsumes,
  ApiOperation,
  ApiParam,
  ApiTags,
} from '@nestjs/swagger';
import type { Ability } from '@casl/ability';
import type { Request } from 'express';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { RequirePermissions } from '@/modules/Roles/RequirePermission.decorator';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { ServiceError } from '@/modules/Items/ServiceError';
import { OB_ENTITY_DEFS } from '../Search/ObEntityTypes';
import { QBO_RESOURCES, QboResource, isQboResource } from './qbo/QboColumns';
import {
  ImportOptions,
  QboImportService,
  RESOURCE_ENTITY,
} from './QboImport.service';
import { OpeningBalancesService } from './OpeningBalances.service';
import { QboTxnImportService, TXN_ENTITY } from './QboTxnImport.service';
import { TXN_RESOURCES, TxnResource, isTxnResource } from './qbo/QboTxnColumns';
import { MAX_FILE_BYTES } from './qbo/QboSheet';
import { QboListImportService } from './QboListImport.service';
import {
  LIST_RESOURCES,
  ListResource,
  isListResource,
} from './qbo/QboListPlanner';
import { OpeningBalancesDto, QboImportBodyDto } from './dtos/Migration.dto';

type AbilityRequest = Request & { ability?: Ability };

const uploadOptions = {
  storage: memoryStorage(),
  limits: { fileSize: MAX_FILE_BYTES },
};

const ALL_RESOURCES = [...QBO_RESOURCES, ...TXN_RESOURCES, ...LIST_RESOURCES];

type AnyResource = QboResource | TxnResource | ListResource;

/** Evenbooks G38 slice 2: item categories use the engine's Item permissions, tax rates TaxRate. */
const LIST_SUBJECT: Record<ListResource, AbilitySubject> = {
  'item-categories': AbilitySubject.Item,
  'tax-rates': AbilitySubject.TaxRate,
};

function resourceOf(value: string): AnyResource {
  if (
    !isQboResource(value) &&
    !isTxnResource(value) &&
    !isListResource(value)
  ) {
    throw new ServiceError(
      'IMPORT_RESOURCE_UNKNOWN',
      `Unknown resource. Use one of: ${ALL_RESOURCES.join(', ')}.`,
    );
  }
  return value;
}

function assertCan(
  req: AbilityRequest,
  actions: string[],
  resource: AnyResource | AbilitySubject,
) {
  // Evenbooks G38: transaction imports check the engine subject of their type.
  const subject = isQboResource(resource)
    ? OB_ENTITY_DEFS[RESOURCE_ENTITY[resource]].subject
    : isTxnResource(resource)
      ? OB_ENTITY_DEFS[TXN_ENTITY[resource]].subject
      : isListResource(resource)
        ? LIST_SUBJECT[resource]
        : resource;
  for (const action of actions) {
    if (!req.ability?.can(action, subject)) {
      throw new ForbiddenException(
        `You do not have permission to ${action} ${subject}`,
      );
    }
  }
}

const truthy = (v: unknown) =>
  v === true || v === 'true' || v === '1' || v === 1;

/** File bytes and options from a multipart upload or a JSON body. */
function readInput(
  file: Express.Multer.File | undefined,
  body: QboImportBodyDto,
  raw: Record<string, any>,
): { buffer: Buffer; options: ImportOptions } {
  const pick = (camel: string, snake: string) =>
    body?.[camel] ?? raw?.[camel] ?? raw?.[snake];
  let buffer: Buffer | undefined = file?.buffer;
  if (!buffer && typeof body?.content === 'string') {
    buffer = Buffer.from(
      body.content,
      body.encoding === 'base64' ? 'base64' : 'utf8',
    );
  }
  if (!buffer || !buffer.length) {
    throw new ServiceError(
      'IMPORT_FILE_REQUIRED',
      'Upload the QuickBooks export as multipart `file`, or send its text as `content`.',
    );
  }
  return {
    buffer,
    options: {
      source: pick('source', 'source'),
      conversionDate: pick('conversionDate', 'conversion_date'),
      skipInvalid: truthy(pick('skipInvalid', 'skip_invalid')),
      batchStart: Number(pick('batchStart', 'batch_start')) || 0,
    },
  };
}

const IMPORT_BODY = {
  schema: {
    type: 'object',
    properties: {
      file: { type: 'string', format: 'binary' },
      source: { type: 'string' },
      conversion_date: { type: 'string', example: '2025-12-31' },
      skip_invalid: { type: 'boolean' },
      batch_start: {
        type: 'integer',
        description:
          "Transaction imports: continue a commit at this transaction (the previous response's next_batch_start).",
      },
      content: { type: 'string', description: 'JSON alternative to file' },
      encoding: { type: 'string', enum: ['utf8', 'base64'] },
    },
  },
};

/** Evenbooks M1/M2: QuickBooks Online migration without Intuit credentials. */
@Controller('ob/migration')
@ApiTags('Evenbooks - Migration')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObMigrationController {
  constructor(
    private readonly qboImport: QboImportService,
    private readonly openingBalances: OpeningBalancesService,
    private readonly txnImport: QboTxnImportService,
    private readonly listImport: QboListImportService,
  ) {}

  @Post('qbo/:resource/dry-run')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'obMigrationQboDryRun',
    summary:
      'Validate a QuickBooks Online CSV/Excel export and show what a commit would do, per row.',
  })
  @ApiParam({ name: 'resource', enum: ALL_RESOURCES })
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiBody(IMPORT_BODY)
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  dryRun(
    @Param('resource') resourceParam: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: QboImportBodyDto,
    @Req() req: AbilityRequest,
  ) {
    const resource = resourceOf(resourceParam);
    // The first step of an import, so it needs what adding records needs.
    assertCan(req, ['View', 'Create'], resource);
    const { buffer, options } = readInput(file, body, req.body);
    if (isTxnResource(resource)) {
      return this.txnImport.dryRun(resource, buffer, options);
    }
    if (isListResource(resource)) {
      return this.listImport.dryRun(resource, buffer, options);
    }
    return this.qboImport.dryRun(resource, buffer, options);
  }

  @Post('qbo/:resource/commit')
  @HttpCode(200)
  @ApiOperation({
    operationId: 'obMigrationQboCommit',
    summary:
      'Import a QuickBooks Online CSV/Excel export. Idempotent by external id: committing the same file again updates the same records.',
  })
  @ApiParam({ name: 'resource', enum: ALL_RESOURCES })
  @ApiConsumes('multipart/form-data', 'application/json')
  @ApiBody(IMPORT_BODY)
  @UseInterceptors(FileInterceptor('file', uploadOptions))
  commit(
    @Param('resource') resourceParam: string,
    @UploadedFile() file: Express.Multer.File | undefined,
    @Body() body: QboImportBodyDto,
    @Req() req: AbilityRequest,
  ) {
    const resource = resourceOf(resourceParam);
    assertCan(req, ['Create', 'Edit'], resource);
    // Open invoices and bills post their lines to Opening Balance Equity: the same
    // permission as the opening-balance routes.
    if (resource === 'invoices' || resource === 'bills') {
      assertCan(req, ['Create', 'Edit'], AbilitySubject.ManualJournal);
    }
    const { buffer, options } = readInput(file, body, req.body);
    if (isTxnResource(resource)) {
      return this.txnImport.commit(resource, buffer, options);
    }
    if (isListResource(resource)) {
      return this.listImport.commit(resource, buffer, options);
    }
    return this.qboImport.commit(resource, buffer, options);
  }

  @Post('opening-balances/dry-run')
  @HttpCode(200)
  // Same permission as posting: the preview exposes ledger balances and conflicting transactions.
  @RequirePermissions(
    { ability: 'Create', subject: AbilitySubject.ManualJournal },
    { ability: 'Edit', subject: AbilitySubject.ManualJournal },
  )
  @ApiOperation({
    operationId: 'obMigrationOpeningBalancesDryRun',
    summary:
      'Preview the opening-balance journal for a conversion date (validation, A/R and A/P checks, conflicts).',
  })
  dryRunOpeningBalances(@Body() dto: OpeningBalancesDto) {
    return this.openingBalances.dryRun(dto);
  }

  @Post('opening-balances')
  @HttpCode(200)
  @RequirePermissions(
    { ability: 'Create', subject: AbilitySubject.ManualJournal },
    { ability: 'Edit', subject: AbilitySubject.ManualJournal },
  )
  @ApiOperation({
    operationId: 'obMigrationOpeningBalancesPost',
    summary:
      'Post opening balances as one journal against Opening Balance Equity. Re-posting edits the same journal.',
  })
  postOpeningBalances(@Body() dto: OpeningBalancesDto) {
    return this.openingBalances.post(dto);
  }
}
