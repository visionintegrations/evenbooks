import {
  Body,
  Controller,
  ForbiddenException,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { ApiOperation, ApiProduces, ApiTags } from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { PermissionGuard } from '@/modules/Roles/Permission.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PermissionCheckedInHandler } from '@/modules/ob/Permissions/PermissionCheckedInHandler.decorator';
import { FormStylePreviewService } from './FormStylePreview.service';
import { FormStylePreviewDto } from './dtos/FormStylePreview.dto';

/** The ability needed to preview a style of each form type: viewing that form type (as for its PDF). */
export const FORM_STYLE_VIEW_SUBJECTS: Record<string, AbilitySubject> = {
  SaleInvoice: AbilitySubject.SaleInvoice,
  SaleEstimate: AbilitySubject.SaleEstimate,
  SaleReceipt: AbilitySubject.SaleReceipt,
  CreditNote: AbilitySubject.CreditNote,
  PaymentReceive: AbilitySubject.PaymentReceive,
};

/** Throws 403 unless the request's ability can view the form type of the style. */
export function assertCanPreview(req: Request, resource: string): void {
  const subject = FORM_STYLE_VIEW_SUBJECTS[resource];
  const ability = (req as any).ability;
  if (!subject || !ability?.can('View', subject)) {
    throw new ForbiddenException(
      `You do not have permission to view ${resource} forms.`,
    );
  }
}

/** Evenbooks M8 P8: custom form styles (design/m8-p8-inventory-styles.md). */
@Controller('ob/form-styles')
@ApiTags('Evenbooks - Custom form styles')
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard, PermissionGuard)
export class ObFormStylesController {
  constructor(private readonly previews: FormStylePreviewService) {}

  @Post('preview')
  // View on the form type chosen in the body: assertCanPreview below.
  @PermissionCheckedInHandler()
  @ApiProduces('text/html')
  @ApiOperation({
    summary:
      'Render an unsaved form style on sample data (HTML). Read-only; show it in a sandboxed iframe.',
  })
  async preview(
    @Body() dto: FormStylePreviewDto,
    @Req() req: Request,
    @Res() res: Response,
  ) {
    assertCanPreview(req, dto.resource);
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
