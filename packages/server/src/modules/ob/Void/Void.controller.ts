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
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import {
  RequiredPermission,
  RequirePermissions,
} from '@/modules/Roles/RequirePermission.decorator';
import { VoidDocumentService } from './VoidDocument.service';
import {
  VOID_DOCUMENTS,
  VOID_DOCUMENTS_BY_TYPE,
  VoidDocumentDescriptor,
} from './VoidDocuments.registry';
import { VoidDocumentDto } from './Void.dto';

/** Void replaces delete, so it needs the document type's Delete permission. */
const VOID_ACTION = 'Delete';
const VIEW_ACTION = 'View';

/** Every permission the void route of `descriptor` requires (ANDed). */
export function voidPermissions(
  descriptor: VoidDocumentDescriptor,
): RequiredPermission[] {
  return (descriptor.voidAbilities ?? [VOID_ACTION]).map((ability) => ({
    ability,
    subject: descriptor.abilitySubject,
  }));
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

/**
 * One controller per document type, so every route gets its own OpenAPI operationId
 * (`<Type>Void_voidDocument`). A single handler mapped to many paths would repeat one
 * operationId on each path and break the generated SDK types.
 */
export const documentVoidController = (descriptor: VoidDocumentDescriptor) => {
  const name = `${descriptor.type}Void`;

  @Controller(descriptor.route)
  @ApiTags('Void')
  @ApiCommonHeaders()
  @UseGuards(AuthorizationGuard, PermissionGuard)
  class DocumentVoidController {
    constructor(readonly voids: VoidDocumentService) {}

    @Post(':id/void')
    @HttpCode(200)
    @RequirePermissions(...voidPermissions(descriptor))
    @ApiOperation({
      summary:
        'Void a posted transaction: keep it with zero amounts and reverse its ledger entries on the original date.',
      operationId: `${name}_voidDocument`,
    })
    async voidDocument(
      @Req() req: Request,
      @Param('id', ParseIntPipe) id: number,
      @Body() dto: VoidDocumentDto,
    ) {
      for (const { ability } of voidPermissions(descriptor)) {
        assertAbility(req, ability, descriptor);
      }
      const data = await this.voids.voidDocument(descriptor, id, dto?.reason);
      return { message: 'The transaction has been voided.', data };
    }

    @Get(':id/void')
    @ApiOperation({
      summary: 'Get the void record of a transaction.',
      operationId: `${name}_getVoid`,
    })
    async getVoid(@Req() req: Request, @Param('id', ParseIntPipe) id: number) {
      assertAbility(req, VIEW_ACTION, descriptor);
      return { data: await this.voids.getVoid(descriptor, id) };
    }
  }
  return DocumentVoidController;
};

export const DOCUMENT_VOID_CONTROLLERS = VOID_DOCUMENTS.map(
  documentVoidController,
);
