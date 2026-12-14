import { HttpStatus } from '@nestjs/common';
import { Response } from 'express';
import { ServiceError } from '@/modules/Items/ServiceError';

export const PDF_SERVICE_UNAVAILABLE = 'PDF_SERVICE_UNAVAILABLE';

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
  if (!content || !content.length) {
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
