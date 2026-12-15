import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsObject, IsOptional, IsString } from 'class-validator';

export const FORM_STYLE_RESOURCES = [
  'SaleInvoice',
  'SaleEstimate',
  'SaleReceipt',
  'CreditNote',
  'PaymentReceive',
];

export class FormStylePreviewDto {
  @IsString()
  @IsIn(FORM_STYLE_RESOURCES)
  @ApiProperty({ enum: FORM_STYLE_RESOURCES })
  resource: string;

  @IsOptional()
  @IsObject()
  @ApiPropertyOptional({
    description:
      'Style attributes as stored on a pdf template (primaryColor, secondaryColor, companyLogoKey, show*, *Label).',
  })
  attributes?: Record<string, unknown>;
}
