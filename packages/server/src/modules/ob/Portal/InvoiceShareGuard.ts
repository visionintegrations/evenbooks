import { HttpStatus } from '@nestjs/common';
import { Knex } from 'knex';
import { ServiceError } from '@/modules/Items/ServiceError';

// Literals, not imports: upstream `PaymentLinks` imports this file, so it stays free of module imports.
const VOIDS_TABLE = 'obDocumentVoids'; // = VoidDocument.service VOIDS_TABLE
const isMissingTable = (e: any) =>
  e?.errno === 1146 || e?.code === 'ER_NO_SUCH_TABLE';

/**
 * Evenbooks M7e (B1): a public link may only show a sent invoice that is not voided. Used by the
 * Evenbooks share link (via `PublicInvoicesService`), the guard on upstream `generate-link`, and the
 * three upstream public `PaymentLinks` services, which serve links made before the guard existed.
 */
export interface PublicInvoiceLike {
  id: number;
  deliveredAt?: unknown;
  $knex(): Knex;
}

export async function isInvoiceShareable(
  invoice: PublicInvoiceLike | null | undefined,
): Promise<boolean> {
  if (!invoice || !invoice.deliveredAt) return false;
  try {
    const voided = await invoice
      .$knex()(VOIDS_TABLE)
      .where({ documentType: 'SaleInvoice', documentId: invoice.id })
      .first('id');
    return !voided;
  } catch (e) {
    if (isMissingTable(e)) return true;
    throw e;
  }
}

/** The answer for a link with no public invoice behind it. */
export const paymentLinkNotFound = () =>
  new ServiceError(
    'PAYMENT_LINK_NOT_FOUND',
    'Link not found.',
    null,
    HttpStatus.NOT_FOUND,
  );

/** 404 (the same answer as an unknown link) unless the invoice is sent and not voided. */
export async function assertInvoicePublic(
  invoice: PublicInvoiceLike | null | undefined,
): Promise<void> {
  if (!(await isInvoiceShareable(invoice))) {
    throw paymentLinkNotFound();
  }
}
