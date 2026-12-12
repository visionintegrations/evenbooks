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
  VoidDocumentDescriptor,
} from './VoidDocuments.registry';
import { VoidDocumentDto } from './Void.dto';

const VOID_PATHS = VOID_DOCUMENTS.map((d) => `${d.route}/:id/void`);

/** Void replaces delete, so it needs the document type's Delete permission. */
const VOID_ACTION = 'Delete';

function descriptorFromRequest(req: Request): VoidDocumentDescriptor {
  const path: string = (req as any).route.path
    .replace(/^\/+/, '')
    .replace(/^api\//, '');
  const route = path.replace(/\/:id\/void$/, '');
  return VOID_DOCUMENTS_BY_ROUTE.get(route);
}

function assertCanVoid(req: Request, descriptor: VoidDocumentDescriptor) {
  const ability = (req as any).ability;
  if (!ability || !ability.can(VOID_ACTION, descriptor.abilitySubject)) {
    throw new ForbiddenException(
      `You do not have permission to void ${descriptor.abilitySubject}`,
    );
  }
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
    assertCanVoid(req, descriptor);
    const data = await this.voids.voidDocument(descriptor, id, dto?.reason);
    return { message: 'The transaction has been voided.', data };
  }

  @Get(VOID_PATHS)
  @ApiOperation({ summary: 'Get the void record of a transaction.' })
  async getVoid(@Req() req: Request, @Param('id', ParseIntPipe) id: number) {
    return { data: await this.voids.getVoid(descriptorFromRequest(req), id) };
  }

  @Get('voids')
  @ApiOperation({
    summary: 'List voided transactions, optionally by document type and ids.',
  })
  async listVoids(
    @Query('document_type') documentType?: string,
    @Query('documentType') documentTypeCamel?: string,
    @Query('ids') ids?: string,
  ) {
    const idList = ids
      ? String(ids).split(',').map(Number).filter(Number.isInteger)
      : undefined;
    return {
      data: await this.voids.listVoids(
        documentType ?? documentTypeCamel,
        idList,
      ),
    };
  }
}
