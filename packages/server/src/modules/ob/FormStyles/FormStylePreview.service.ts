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
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { PdfTemplateModel } from '@/modules/PdfTemplate/models/PdfTemplate';
import { DocumentModel } from '@/modules/Attachments/models/Document.model';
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

/** Preview request bounds: style attributes are a few dozen short flags, labels and colours. */
export const MAX_PREVIEW_ATTRIBUTES = 64;
export const MAX_PREVIEW_STRING_LENGTH = 500;

function assertPreviewAttributesBounded(attributes: unknown) {
  if (!attributes || typeof attributes !== 'object') return;
  const entries = Object.entries(attributes);
  if (
    entries.length > MAX_PREVIEW_ATTRIBUTES ||
    entries.some(
      ([k, v]) =>
        k.length > MAX_PREVIEW_STRING_LENGTH ||
        (typeof v === 'string' && v.length > MAX_PREVIEW_STRING_LENGTH),
    )
  ) {
    throw new ServiceError(
      'FORM_STYLE_ATTRIBUTES_TOO_LARGE',
      `A style preview takes at most ${MAX_PREVIEW_ATTRIBUTES} attributes of at most ${MAX_PREVIEW_STRING_LENGTH} characters.`,
      undefined,
      HttpStatus.BAD_REQUEST,
    );
  }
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
    @Inject(PdfTemplateModel.name)
    private readonly pdfTemplateModel: TenantModelProxy<
      typeof PdfTemplateModel
    >,
    @Inject(DocumentModel.name)
    private readonly documentModel: TenantModelProxy<typeof DocumentModel>,
  ) {}

  /**
   * A logo key is used only when it is already a logo of this tenant (the organization logo or the logo of a
   * saved form style) and its stored document is an image. Anything else is ignored.
   */
  public async isKnownLogoKey(
    key: string,
    orgLogoKey?: string | null,
  ): Promise<boolean> {
    if (!key) return false;
    let known = !!orgLogoKey && key === orgLogoKey;
    if (!known) {
      const templates = await this.pdfTemplateModel().query();
      known = templates.some((t) => t.attributes?.companyLogoKey === key);
    }
    if (!known) return false;
    const doc = await this.documentModel().query().findOne({ key });
    return !!doc && /^image\//i.test(String(doc.mimeType || ''));
  }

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
    assertPreviewAttributesBounded(attributes);
    const style = pickStyleAttributes(defaults, attributes);
    const branding = await this.orgBranding.execute();
    const logoKey =
      typeof style.companyLogoKey === 'string' ? style.companyLogoKey : '';
    delete style.companyLogoKey;
    const props: Record<string, any> = {
      ...defaults,
      ...branding,
      ...style,
    };
    if (
      logoKey &&
      (await this.isKnownLogoKey(logoKey, branding.companyLogoKey))
    ) {
      props.companyLogoKey = logoKey;
      props.companyLogoUri = await this.presignedUrl
        .getPresignedUrl(logoKey)
        .catch(() => '');
    }
    return render(props);
  }
}
