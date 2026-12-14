import { Module } from '@nestjs/common';
import { S3Module } from '@/modules/S3/S3.module';
import { AttachmentsModule } from '@/modules/Attachments/Attachment.module';
import { GetAttachment } from '@/modules/Attachments/GetAttachment';
import { DeleteAttachment } from '@/modules/Attachments/DeleteAttachment';
import { ObAttachmentsService } from './ObAttachments.service';
import { ObAttachmentsController } from './ObAttachments.controller';

/**
 * Evenbooks M8 P7: attachments list, link/unlink (contacts included), download and delete.
 * See docs/evenbooks/design/m8-p7-register-attachments.md.
 */
@Module({
  imports: [S3Module, AttachmentsModule],
  controllers: [ObAttachmentsController],
  providers: [ObAttachmentsService, GetAttachment, DeleteAttachment],
})
export class ObAttachmentsModule {}
