import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ServiceError } from '@/modules/Items/ServiceError';
import { GetOrganizationBrandingAttributesService } from '@/modules/PdfTemplate/queries/GetOrganizationBrandingAttributes.service';
import { GetAttachmentPresignedUrl } from '@/modules/Attachments/GetAttachmentPresignedUrl';
import { sanitizePdfTemplateAttributes } from '@/modules/PdfTemplate/utils/sanitizePdfTemplateAttributes';
import { defaultInvoicePdfTemplateAttributes } from '@/modules/SaleInvoices/constants';
import { defaultEstimatePdfBrandingAttributes } from '@/modules/SaleEstimates/constants';
import { defaultSaleReceiptBrandingAttributes } from '@/modules/SaleReceipts/constants';
import { defaultCreditNoteBrandingAttributes } from '@/modules/CreditNotes/constants';
import { defaultPaymentReceivedPdfTemplateAttributes } from '@/modules/PaymentReceived/constants';
import {
  FORM_STYLE_RENDERERS,
  FormStyleRenderer,
} from './FormStyleRenderers.types';

/** Default attributes (with sample lines) of each pdf template resource. */
export const FORM_STYLE_DEFAULTS: Record<string, Record<string, any>> = {
  SaleInvoice: defaultInvoicePdfTemplateAttributes,
  SaleEstimate: defaultEstimatePdfBrandingAttributes,
  SaleReceipt: defaultSaleReceiptBrandingAttributes,
  CreditNote: defaultCreditNoteBrandingAttributes,
  PaymentReceive: defaultPaymentReceivedPdfTemplateAttributes,
};

/** Style attributes a form style may set: colours, the logo key, `show*` flags and `*Label` texts. */
export function isStyleAttributeKey(key: string): boolean {
  return (
    key === 'primaryColor' ||
    key === 'secondaryColor' ||
    key === 'companyLogoKey' ||
    /^show[A-Z]/.test(key) ||
    /[a-z]Label$/.test(key)
  );
}

/**
 * Keeps the style attributes the resource knows (plus the logo key), with a value of the default's type
 * (boolean flags, string labels and colours), then HTML-sanitizes the strings as the engine does on save.
 */
export function pickStyleAttributes(
  defaults: Record<string, any>,
  attributes: Record<string, unknown> = {},
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(attributes ?? {})) {
    if (!isStyleAttributeKey(key)) continue;
    if (key !== 'companyLogoKey' && !(key in defaults)) continue;
    const expected = key.startsWith('show') ? 'boolean' : 'string';
    if (typeof value !== expected) continue;
    picked[key] = value;
  }
  return sanitizePdfTemplateAttributes(picked);
}

export interface FormStylePreviewInput {
  resource: string;
  attributes?: Record<string, unknown>;
}

/**
 * Evenbooks M8 P8: renders a form style that is not saved yet (design/m8-p8-inventory-styles.md, engine change
 * 3). Read-only: the upstream paper template of the resource, fed with the resource defaults and sample lines,
 * the organization branding, and the submitted style attributes.
 */
@Injectable()
export class FormStylePreviewService {
  constructor(
    private readonly orgBranding: GetOrganizationBrandingAttributesService,
    private readonly presignedUrl: GetAttachmentPresignedUrl,
    @Inject(FORM_STYLE_RENDERERS)
    private readonly renderers: Record<string, FormStyleRenderer>,
  ) {}

  public async preview({
    resource,
    attributes,
  }: FormStylePreviewInput): Promise<string> {
    const defaults = FORM_STYLE_DEFAULTS[resource];
    const render = this.renderers[resource];
    if (!defaults || !render) {
      throw new ServiceError(
        'FORM_STYLE_RESOURCE_INVALID',
        `Unknown form type ${resource}.`,
        { resources: Object.keys(FORM_STYLE_DEFAULTS) },
        HttpStatus.BAD_REQUEST,
      );
    }
    const style = pickStyleAttributes(defaults, attributes);
    const branding = await this.orgBranding.execute();
    const props: Record<string, any> = {
      ...defaults,
      ...branding,
      ...style,
    };
    if (typeof style.companyLogoKey === 'string' && style.companyLogoKey) {
      props.companyLogoUri = await this.presignedUrl
        .getPresignedUrl(style.companyLogoKey)
        .catch(() => '');
    }
    return render(props);
  }
}
