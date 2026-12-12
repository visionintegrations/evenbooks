/**
 * Evenbooks (A1): void endpoints for every posting document type.
 * `POST /api/<document route>/:id/void`, `GET /api/<document route>/:id/void`, `GET /api/voids`.
 */
import {
  Body,
  Controller,
  ForbiddenException,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Request } from 'express';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { VoidDocumentService } from './VoidDocument.service';
import {
  VOID_DOCUMENTS,
  VOID_DOCUMENTS_BY_ROUTE,
  VOID_DOCUMENTS_BY_TYPE,
  VoidDocumentDescriptor,
} from './VoidDocuments.registry';
import { VoidDocumentDto } from './Void.dto';

const VOID_PATHS = VOID_DOCUMENTS.map((d) => `${d.route}/:id/void`);

/** Void replaces delete, so it needs the document type's Delete permission. */
const VOID_ACTION = 'Delete';
const VIEW_ACTION = 'View';

function descriptorFromRequest(req: Request): VoidDocumentDescriptor {
  const path: string = (req as any).route.path
    .replace(/^\/+/, '')
    .replace(/^api\//, '');
  const route = path.replace(/\/:id\/void$/, '');
  return VOID_DOCUMENTS_BY_ROUTE.get(route);
}

/** Throws 403 unless the request's CASL ability allows `action` on the type. */
export function assertAbility(
  req: Request,
  action: string,
  descriptor: VoidDocumentDescriptor,
) {
  const ability = (req as any).ability;
  if (
    !descriptor ||
    !ability ||
    !ability.can(action, descriptor.abilitySubject)
  ) {
    throw new ForbiddenException(
      `You do not have permission to ${action.toLowerCase()} ${descriptor?.abilitySubject ?? 'this document'}`,
    );
  }
}

/** Document types whose void records the user may read (the type's View ability). */
export function viewableTypes(req: Request): string[] {
  const ability = (req as any).ability;
  if (!ability) return [];
  return VOID_DOCUMENTS.filter((d) =>
    ability.can(VIEW_ACTION, d.abilitySubject),
  ).map((d) => d.type);
}

@Controller()
@ApiTags('Void')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard)
export class VoidController {
  constructor(private readonly voids: VoidDocumentService) {}

  @Post(VOID_PATHS)
  @HttpCode(200)
  @ApiOperation({
    summary:
      'Void a posted transaction: keep it with zero amounts and reverse its ledger entries on the original date.',
  })
  async voidDocument(
    @Req() req: Request,
    @Param('id', ParseIntPipe) id: number,
    @Body() dto: VoidDocumentDto,
  ) {
    const descriptor = descriptorFromRequest(req);
    assertAbility(req, VOID_ACTION, descriptor);
    const data = await this.voids.voidDocument(descriptor, id, dto?.reason);
    return { message: 'The transaction has been voided.', data };
  }

  @Get(VOID_PATHS)
  @ApiOperation({ summary: 'Get the void record of a transaction.' })
  async getVoid(@Req() req: Request, @Param('id', ParseIntPipe) id: number) {
    const descriptor = descriptorFromRequest(req);
    assertAbility(req, VIEW_ACTION, descriptor);
    return { data: await this.voids.getVoid(descriptor, id) };
  }

  @Get('voids')
  @ApiOperation({
    summary: 'List voided transactions, optionally by document type and ids.',
  })
  async listVoids(
    @Req() req: Request,
    @Query('document_type') documentType?: string,
    @Query('documentType') documentTypeCamel?: string,
    @Query('ids') ids?: string,
  ) {
    const idList = ids
      ? String(ids).split(',').map(Number).filter(Number.isInteger)
      : undefined;
    const type = documentType ?? documentTypeCamel;
    if (type) {
      const descriptor = VOID_DOCUMENTS_BY_TYPE.get(type);
      // Unknown types fall through to the service's DOCUMENT_TYPE_INVALID error.
      if (descriptor) assertAbility(req, VIEW_ACTION, descriptor);
      return { data: await this.voids.listVoids(type, idList) };
    }
    // No type given: only the types the user can view.
    const allowed = viewableTypes(req);
    if (!allowed.length) return { data: [] };
    return { data: await this.voids.listVoids(undefined, idList, allowed) };
  }
}
