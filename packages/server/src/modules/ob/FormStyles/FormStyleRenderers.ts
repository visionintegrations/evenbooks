import {
  renderCreditNotePaperTemplateHtml,
  renderEstimatePaperTemplateHtml,
  renderInvoicePaperTemplateHtml,
  renderPaymentReceivedPaperTemplateHtml,
  renderReceiptPaperTemplateHtml,
} from '@bigcapital/pdf-templates';

import { FormStyleRenderer } from './FormStyleRenderers.types';

/** The upstream paper template renderers the engine PDFs use, by pdf template resource. */
export const formStyleRenderers: Record<string, FormStyleRenderer> = {
  SaleInvoice: (p) => renderInvoicePaperTemplateHtml(p as any),
  SaleEstimate: (p) => renderEstimatePaperTemplateHtml(p as any),
  SaleReceipt: (p) => renderReceiptPaperTemplateHtml(p as any),
  CreditNote: (p) => renderCreditNotePaperTemplateHtml(p as any),
  PaymentReceive: (p) => renderPaymentReceivedPaperTemplateHtml(p as any),
};
