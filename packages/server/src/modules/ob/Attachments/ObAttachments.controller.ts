import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Post,
  Query,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Response } from 'express';
import { pipeline } from 'node:stream/promises';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { RequirePermission } from '@/modules/Roles/RequirePermission.decorator';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { AttachmentAction } from '@/modules/Attachments/Attachments.types';
import { ObAttachmentsService } from './ObAttachments.service';
import { attachmentContentDisposition } from '../common/attachmentPolicy';
import {
  AttachmentKeyQueryDto,
  AttachmentLinkBodyDto,
  AttachmentListQueryDto,
} from './dtos/ObAttachments.dto';

/**
 * Evenbooks M8 P7 attachments (see docs/evenbooks/design/m8-p7-register-attachments.md). The key holds a `/`, so it
 * travels in the query or the body, never in the path.
 */
@Controller('ob/attachments')
@ApiTags('Evenbooks - Attachments')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObAttachmentsController {
  constructor(private readonly attachments: ObAttachmentsService) {}

  @Get('status')
  @ApiOperation({
    operationId: 'getObAttachmentsStatus',
    summary: 'Whether file storage for attachments is configured.',
  })
  status() {
    return this.attachments.status();
  }

  @Get()
  @RequirePermission(AttachmentAction.View, AbilitySubject.Attachment)
  @ApiOperation({
    operationId: 'listObAttachments',
    summary:
      'Every attachment (or one record’s) with the records it is attached to.',
  })
  list(@Query() query: AttachmentListQueryDto) {
    return this.attachments.list(query);
  }

  @Get('file')
  @RequirePermission(AttachmentAction.View, AbilitySubject.Attachment)
  @ApiOperation({
    operationId: 'downloadObAttachment',
    summary: 'Downloads an attachment under its original file name.',
  })
  async file(@Query() query: AttachmentKeyQueryDto, @Res() res: Response) {
    const file = await this.attachments.file(query.key);
    res.set('Content-Type', file.contentType);
    res.set('Content-Disposition', attachmentContentDisposition(file.name));
    res.set('X-Content-Type-Options', 'nosniff');
    if (file.contentLength !== undefined) {
      res.set('Content-Length', String(file.contentLength));
    }
    await pipeline(file.body, res);
  }

  @Post('link')
  @HttpCode(200)
  @RequirePermission(AttachmentAction.Create, AbilitySubject.Attachment)
  @ApiOperation({
    operationId: 'linkObAttachment',
    summary: 'Attaches an uploaded file to a transaction, customer or vendor.',
  })
  link(@Body() body: AttachmentLinkBodyDto) {
    return this.attachments.link(body.key, body.modelRef, body.modelId);
  }

  @Post('unlink')
  @HttpCode(200)
  @RequirePermission(AttachmentAction.Delete, AbilitySubject.Attachment)
  @ApiOperation({
    operationId: 'unlinkObAttachment',
    summary:
      'Removes a file from a record; the file stays in the attachments list.',
  })
  unlink(@Body() body: AttachmentLinkBodyDto) {
    return this.attachments.unlink(body.key, body.modelRef, body.modelId);
  }

  @Delete()
  @RequirePermission(AttachmentAction.Delete, AbilitySubject.Attachment)
  @ApiOperation({
    operationId: 'deleteObAttachment',
    summary: 'Deletes a file and removes it from every record.',
  })
  remove(@Query() query: AttachmentKeyQueryDto) {
    return this.attachments.delete(query.key);
  }
}
