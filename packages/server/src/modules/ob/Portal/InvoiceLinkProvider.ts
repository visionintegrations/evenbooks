import { Injectable, Logger } from '@nestjs/common';
import { InvoicePaymentsService } from '../Payments/InvoicePayments.service';

/**
 * Evenbooks M7b: injection token the upstream invoice email (`SendSaleInvoiceMailCommon`) asks for,
 * optionally, to get the "View invoice" button link. Without it, upstream uses its own link.
 */
export const OB_INVOICE_LINK_PROVIDER = 'OB_INVOICE_LINK_PROVIDER';

export interface ObInvoiceLinkProvider {
  /**
   * The button URL and label; `hideButton` when the invoice has no public page (draft or voided), so
   * the email goes out without a button (also on any error); or null to fall back to the upstream
   * link, only for a sent, not-voided invoice when no public base URL is set. Never throws.
   */
  invoiceMailLink(invoiceId: number): Promise<ObInvoiceMailLink | null>;
}

export type ObInvoiceMailLink =
  | { url: string; label: string }
  | { hideButton: true };

export const MAIL_BUTTON_LABELS = {
  pay: 'Pay invoice',
  view: 'View invoice',
} as const;

@Injectable()
export class ObInvoiceMailLinkProvider implements ObInvoiceLinkProvider {
  private readonly logger = new Logger(ObInvoiceMailLinkProvider.name);

  constructor(private readonly invoicePayments: InvoicePaymentsService) {}

  async invoiceMailLink(invoiceId: number): Promise<ObInvoiceMailLink | null> {
    try {
      const link = await this.invoicePayments.mailLink(invoiceId);
      if (!link) return null;
      if (!link.url) return { hideButton: true };
      return {
        url: link.url,
        label: link.payable ? MAIL_BUTTON_LABELS.pay : MAIL_BUTTON_LABELS.view,
      };
    } catch (e) {
      // An email must still go out, but never with upstream's public link: we could not tell whether
      // the invoice is a draft or voided, so send it without the button.
      this.logger.error(
        `Could not build the invoice ${invoiceId} email link: ${
          (e as Error)?.message ?? e
        }`,
      );
      return { hideButton: true };
    }
  }
}
