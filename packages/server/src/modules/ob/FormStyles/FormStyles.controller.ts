import { Body, Controller, Post, Res, UseGuards } from '@nestjs/common';
import { Response } from 'express';
import { ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { FormStylePreviewService } from './FormStylePreview.service';
import { FormStylePreviewDto } from './dtos/FormStylePreview.dto';

/** Evenbooks M8 P8: custom form styles (design/m8-p8-inventory-styles.md). */
@Controller('ob/form-styles')
@ApiTags('Evenbooks - Custom form styles')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard)
export class ObFormStylesController {
  constructor(private readonly previews: FormStylePreviewService) {}

  @Post('preview')
  @ApiProduces('text/html')
  @ApiOperation({
    summary:
      'Render an unsaved form style on sample data (HTML). Read-only; show it in a sandboxed iframe.',
  })
  async preview(@Body() dto: FormStylePreviewDto, @Res() res: Response) {
    const html = await this.previews.preview(dto);
    res
      .status(200)
      .set({
        'Content-Type': 'text/html; charset=utf-8',
        'Cache-Control': 'no-store',
        'Content-Security-Policy': "script-src 'none'",
      })
      .send(html);
  }
}
