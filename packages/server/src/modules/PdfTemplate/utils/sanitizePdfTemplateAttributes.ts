import * as sanitizeHtml from 'sanitize-html';
import { withoutTenantOwnedAttributes } from '@/modules/ob/common/pdfAddress';

const SANITIZE_OPTIONS: sanitizeHtml.IOptions = {
  allowedTags: [
    'br',
    'b',
    'i',
    'u',
    'strong',
    'em',
    'p',
    'span',
    'a',
    'ul',
    'ol',
    'li',
  ],
  allowedAttributes: {
    a: ['href'],
  },
  allowedSchemes: ['http', 'https', 'mailto'],
  disallowedTagsMode: 'discard',
};

export function sanitizePdfTemplateAttributes(
  attributes: Record<string, unknown>,
): Record<string, unknown> {
  const sanitized: Record<string, unknown> = {};
  // Evenbooks: the company address comes from the organization settings, so it is not stored.
  for (const [key, value] of Object.entries(
    withoutTenantOwnedAttributes(attributes),
  )) {
    sanitized[key] =
      typeof value === 'string' ? sanitizeHtml(value, SANITIZE_OPTIONS) : value;
  }
  return sanitized;
}
