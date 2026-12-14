import { GetSaleInvoice } from '../queries/GetSaleInvoice.service';
import {
  DEFAULT_INVOICE_MAIL_CONTENT,
  DEFAULT_INVOICE_MAIL_SUBJECT,
} from '../constants';
import { GetInvoicePaymentMail } from '../queries/GetInvoicePaymentMail.service';
import { GenerateShareLink } from './GenerateInvoicePaymentLink.service';
import { Inject, Injectable, Optional } from '@nestjs/common';
import {
  OB_INVOICE_LINK_PROVIDER,
  ObInvoiceLinkProvider,
} from '@/modules/ob/Portal/InvoiceLinkProvider';
import { SaleInvoice } from '../models/SaleInvoice';
import { ContactMailNotification } from '@/modules/MailNotification/ContactMailNotification';
import { SaleInvoiceMailOptions } from '../SaleInvoice.types';

@Injectable()
export class SendSaleInvoiceMailCommon {
  constructor(
    private getSaleInvoiceService: GetSaleInvoice,
    private contactMailNotification: ContactMailNotification,
    private getInvoicePaymentMail: GetInvoicePaymentMail,
    private generatePaymentLinkService: GenerateShareLink,

    @Inject(SaleInvoice.name)
    private readonly saleInvoiceModel: () => typeof SaleInvoice,

    // Evenbooks M7b: public invoice page link (reused across sends), when the Evenbooks module is loaded.
    @Optional()
    @Inject(OB_INVOICE_LINK_PROVIDER)
    private readonly obInvoiceLink?: ObInvoiceLinkProvider,
  ) {}

  /**
   * Retrieves the mail options.
   * @param {number} invoiceId - Invoice id.
   * @param {string} defaultSubject - Subject text.
   * @param {string} defaultBody - Subject body.
   * @returns {Promise<SaleInvoiceMailOptions>}
   */
  public async getInvoiceMailOptions(
    invoiceId: number,
    defaultSubject: string = DEFAULT_INVOICE_MAIL_SUBJECT,
    defaultMessage: string = DEFAULT_INVOICE_MAIL_CONTENT,
  ): Promise<SaleInvoiceMailOptions> {
    const saleInvoice = await this.saleInvoiceModel()
      .query()
      .findById(invoiceId)
      .throwIfNotFound();

    const contactMailDefaultOptions =
      await this.contactMailNotification.getDefaultMailOptions(
        saleInvoice.customerId,
      );
    const formatArgs = await this.getInvoiceFormatterArgs(invoiceId);

    return {
      ...contactMailDefaultOptions,
      subject: defaultSubject,
      message: defaultMessage,
      attachInvoice: true,
      formatArgs,
    };
  }

  /**
   * Formats the given invoice mail options.
   * @param {number} invoiceId
   * @param {SaleInvoiceMailOptions} mailOptions
   * @returns {Promise<SaleInvoiceMailOptions>}
   */
  public async formatInvoiceMailOptions(
    invoiceId: number,
    mailOptions: SaleInvoiceMailOptions,
  ): Promise<SaleInvoiceMailOptions> {
    const formatterArgs = await this.getInvoiceFormatterArgs(invoiceId);
    const formattedOptions =
      await this.contactMailNotification.formatMailOptions(
        mailOptions,
        formatterArgs,
      );
    // Evenbooks M7b: prefer the Evenbooks public invoice link; fall back to upstream's.
    const obLink = this.obInvoiceLink
      ? await this.obInvoiceLink.invoiceMailLink(invoiceId)
      : null;
    // Generates the a new payment link for the given invoice.
    // Evenbooks: a draft or voided invoice has no public page, so the email has no button ('').
    const paymentLink = obLink
      ? { link: 'url' in obLink ? obLink.url : '' }
      : await this.generatePaymentLinkService.generatePaymentLink(
          invoiceId,
          'public',
        );
    const message = await this.getInvoicePaymentMail.getMailTemplate(
      invoiceId,
      {
        // # Invoice message
        invoiceMessage: formattedOptions.message,
        preview: formattedOptions.message,

        // # Payment link
        viewInvoiceButtonUrl: paymentLink.link,
        ...(obLink && 'label' in obLink
          ? { viewInvoiceButtonLabel: obLink.label }
          : {}),
      },
    );
    return { ...formattedOptions, message };
  }

  /**
   * Retrieves the formatted text of the given sale invoice.
   * @param {number} invoiceId - Sale invoice id.
   * @param {string} text - The given text.
   * @returns {Promise<string>}
   */
  public getInvoiceFormatterArgs = async (
    invoiceId: number,
  ): Promise<Record<string, string | number>> => {
    const invoice = await this.getSaleInvoiceService.getSaleInvoice(invoiceId);
    const commonArgs = await this.contactMailNotification.getCommonFormatArgs();

    return {
      ...commonArgs,
      'Customer Name': invoice.customer.displayName,
      'Invoice Number': invoice.invoiceNo,
      'Invoice Due Amount': invoice.dueAmountFormatted,
      'Invoice Due Date': invoice.dueDateFormatted,
      'Invoice Date': invoice.invoiceDateFormatted,
      'Invoice Amount': invoice.totalFormatted,
      'Overdue Days': invoice.overdueDays,
    };
  };
}
