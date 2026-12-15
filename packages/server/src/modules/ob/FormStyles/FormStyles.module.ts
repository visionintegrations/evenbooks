import { Module } from '@nestjs/common';
import { TenancyModule } from '@/modules/Tenancy/Tenancy.module';
import { PdfTemplatesModule } from '@/modules/PdfTemplate/PdfTemplates.module';
import { AttachmentsModule } from '@/modules/Attachments/Attachment.module';
import { ObFormStylesController } from './FormStyles.controller';
import { FormStylePreviewService } from './FormStylePreview.service';
import { formStyleRenderers } from './FormStyleRenderers';
import { FORM_STYLE_RENDERERS } from './FormStyleRenderers.types';

/** Evenbooks M8 P8: form style preview. Styles themselves use the upstream /api/pdf-templates endpoints. */
@Module({
  imports: [TenancyModule, PdfTemplatesModule, AttachmentsModule],
  controllers: [ObFormStylesController],
  providers: [
    FormStylePreviewService,
    { provide: FORM_STYLE_RENDERERS, useValue: formStyleRenderers },
  ],
})
export class ObFormStylesModule {}
