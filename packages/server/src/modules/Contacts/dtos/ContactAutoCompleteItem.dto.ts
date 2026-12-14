import { ApiProperty } from '@nestjs/swagger';

export class ContactAutoCompleteItemDto {
  @ApiProperty({
    description: 'Contact id.',
    example: 12,
  })
  id: number;

  @ApiProperty({
    description: 'Display name of the contact (customer or vendor).',
    example: 'Acme Inc.',
  })
  displayName: string;

  @ApiProperty({
    description: 'Contact service type.',
    enum: ['customer', 'vendor'],
    example: 'vendor',
  })
  contactService: 'customer' | 'vendor';

  @ApiProperty({
    description: 'Contact type (individual or business).',
    example: 'business',
  })
  contactType: string;

  @ApiProperty({
    description: 'Formatted contact service.',
    example: 'Vendor',
  })
  formattedContactService: string;

  @ApiProperty({
    description: 'Currency code of the contact.',
    example: 'USD',
  })
  currencyCode: string;
}
