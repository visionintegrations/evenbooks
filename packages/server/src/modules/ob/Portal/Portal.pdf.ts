import { HttpStatus } from '@nestjs/common';
import { Response } from 'express';
import { ServiceError } from '@/modules/Items/ServiceError';

export const PDF_SERVICE_UNAVAILABLE = 'PDF_SERVICE_UNAVAILABLE';

const PDF_MAGIC = Buffer.from('%PDF-');
const isPdf = (content: Buffer) =>
  Buffer.isBuffer(content) &&
  content.subarray(0, PDF_MAGIC.length).equals(PDF_MAGIC);

/**
 * Sends a generated PDF. When PDF generation failed (the PDF service is down or unreachable, so the
 * content is missing or empty) it throws a 503 `PDF_SERVICE_UNAVAILABLE` instead of crashing on the
 * missing buffer.
 */
export const sendPdf = (
  res: Response,
  [content, filename]: [Buffer | undefined | null, string],
  disposition: 'attachment' | 'inline' = 'attachment',
) => {
  // M7e (B2): also refuse anything that is not a PDF, so an error body is never sent as one.
  if (!content || !content.length || !isPdf(content)) {
    throw new ServiceError(
      PDF_SERVICE_UNAVAILABLE,
      'The PDF could not be created right now. Please try again later.',
      undefined,
      HttpStatus.SERVICE_UNAVAILABLE,
    );
  }
  const base = filename || 'document';
  const name = base.endsWith('.pdf') ? base : `${base}.pdf`;
  res.set({
    'Content-Type': 'application/pdf',
    'Content-Length': content.length,
    'Content-Disposition': `${disposition}; filename="${name}"`,
    'Referrer-Policy': 'no-referrer',
  });
  res.send(content);
};
