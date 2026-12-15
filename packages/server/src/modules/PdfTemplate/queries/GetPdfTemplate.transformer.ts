// import { getTransactionTypeLabel } from '@/utils/transactions-types';
import { Transformer } from '../../Transformer/Transformer';
import { withoutTenantOwnedAttributes } from '@/modules/ob/common/pdfAddress';

export class GetPdfTemplateTransformer extends Transformer {
  /**
   * Included attributes.
   * @returns {string[]}
   */
  public includeAttributes = (): string[] => {
    return [
      'createdAtFormatted',
      'resourceFormatted',
      'attributes',
      'companyLogoUri',
    ];
  };

  /**
   * Formats the creation date of the PDF template.
   * @param {Object} template
   * @returns {string} A formatted string representing the creation date of the template.
   */
  protected createdAtFormatted = (template) => {
    return this.formatDate(template.createdAt);
  };

  /**
   * Formats the creation date of the PDF template.
   * @param {Object} template -
   * @returns {string} A formatted string representing the creation date of the template.
   */
  protected resourceFormatted = (_template) => {
    // return getTransactionTypeLabel(template.resource);
  };

  /**
   * Retrieves the company logo URI.
   * @param {Object} template
   * @returns {string | null}
   */
  protected companyLogoUri = (template) => {
    return template.companyLogoUri;
  };

  /**
   * Retrieves transformed brand attributes.
   * @param {} template
   * @returns
   */
  protected attributes = (template) => {
    // Evenbooks: older rows may still hold a company address; it is not returned.
    return this.item(
      withoutTenantOwnedAttributes(template.attributes),
      new GetPdfTemplateAttributesTransformer(),
    );
  };
}

class GetPdfTemplateAttributesTransformer extends Transformer {
  /**
   * Included attributes.
   * @returns {string[]}
   */
  public includeAttributes = (): string[] => {
    return [];
  };
}
