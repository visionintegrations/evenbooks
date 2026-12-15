import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Contact } from '../models/Contact';
import { Inject, Injectable } from '@nestjs/common';

import {
  CONTACTS_AUTO_COMPLETE_MAX_LIMIT,
  GetContactsAutoCompleteQuery,
} from '../dtos/GetContactsAutoCompleteQuery.dto';

/** Evenbooks: the fields a contact picker needs, and nothing else. */
export interface ContactAutoCompleteItem {
  id: number;
  displayName: string;
  contactService: string;
  contactType: string;
  formattedContactService: string;
  currencyCode: string;
}

@Injectable()
export class GetAutoCompleteContactsService {
  constructor(
    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,
  ) {}

  /**
   * Retrieve auto-complete contacts list.
   * Evenbooks: only the given contact services (customer, vendor) are listed,
   * with the picker fields only, and the limit is capped.
   * @param {GetContactsAutoCompleteQuery} queryDto
   * @param {string[]} contactServices - contact services the member may view.
   * @return {ContactAutoCompleteItem[]}
   */
  async autocompleteContacts(
    queryDto: GetContactsAutoCompleteQuery,
    contactServices: string[] = ['customer', 'vendor'],
  ): Promise<ContactAutoCompleteItem[]> {
    if (contactServices.length === 0) return [];

    const limit = Math.min(
      queryDto?.limit ?? 10,
      CONTACTS_AUTO_COMPLETE_MAX_LIMIT,
    );
    const contacts = await this.contactModel()
      .query()
      .whereIn('contact_service', contactServices)
      .onBuild((builder) => {
        if (queryDto?.keyword) {
          builder.where('display_name', 'LIKE', `%${queryDto.keyword}%`);
        }
        builder.limit(limit);
      });
    return contacts.map((contact) => ({
      id: contact.id,
      displayName: contact.displayName,
      contactService: contact.contactService,
      contactType: contact.contactType,
      formattedContactService: contact.formattedContactService,
      currencyCode: contact.currencyCode,
    }));
  }
}
