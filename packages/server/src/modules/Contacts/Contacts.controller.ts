import {
  Controller,
  ForbiddenException,
  Get,
  Inject,
  Query,
  Param,
  Patch,
  ParseIntPipe,
  Req,
  UseGuards,
} from '@nestjs/common';
import type { Ability } from '@casl/ability';
import {
  ApiTags,
  ApiOperation,
  ApiParam,
  ApiResponse,
  ApiExtraModels,
  getSchemaPath,
} from '@nestjs/swagger';
import { ApiCommonHeaders } from '@/common/decorators/ApiCommonHeaders';
import { GetContactsAutoCompleteQuery } from './dtos/GetContactsAutoCompleteQuery.dto';
import { ContactAutoCompleteItemDto } from './dtos/ContactAutoCompleteItem.dto';
import { ContactResponseDto } from './dtos/ContactResponse.dto';
import { GetAutoCompleteContactsService } from './queries/GetAutoCompleteContacts.service';
import { GetContactService } from './queries/GetContact.service';
import { ActivateContactService } from './commands/ActivateContact.service';
import { InactivateContactService } from './commands/InactivateContact.service';
import { Contact } from './models/Contact';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { AuthorizationGuard } from '@/modules/Roles/Authorization.guard';
import { AbilitySubject } from '@/modules/Roles/Roles.types';
import { PermissionCheckedInHandler } from '@/modules/ob/Permissions/PermissionCheckedInHandler.decorator';

type AbilityRequest = { ability?: Ability };

@Controller('contacts')
@ApiTags('Contacts')
@ApiExtraModels(ContactAutoCompleteItemDto, ContactResponseDto)
@ApiCommonHeaders()
@UseGuards(AuthorizationGuard)
export class ContactsController {
  constructor(
    private readonly getAutoCompleteService: GetAutoCompleteContactsService,
    private readonly getContactService: GetContactService,
    private readonly activateContactService: ActivateContactService,
    private readonly inactivateContactService: InactivateContactService,

    @Inject(Contact.name)
    private readonly contactModel: TenantModelProxy<typeof Contact>,
  ) {}

  /**
   * Evenbooks: a contact is a customer or a vendor, so the member needs the
   * permission of that kind of contact.
   */
  private async assertContactAbility(
    req: AbilityRequest,
    contactId: number,
    action: 'View' | 'Edit',
  ) {
    const { ability } = req;
    if (ability?.can('manage', 'all')) return;
    const contact = await this.contactModel().query().findById(contactId);
    const subject =
      contact?.contactService === 'vendor'
        ? AbilitySubject.Vendor
        : AbilitySubject.Customer;
    if (!ability || !ability.can(action, subject)) {
      throw new ForbiddenException(
        `You do not have permission to ${action} ${subject}`,
      );
    }
  }

  @Get('auto-complete')
  @ApiOperation({ summary: 'Get the auto-complete contacts' })
  @ApiResponse({
    status: 200,
    description: 'Contacts auto-complete list.',
    schema: {
      type: 'array',
      items: { $ref: getSchemaPath(ContactAutoCompleteItemDto) },
    },
  })
  @PermissionCheckedInHandler()
  getAutoComplete(
    @Req() req: AbilityRequest,
    @Query() query: GetContactsAutoCompleteQuery,
  ) {
    // Evenbooks: list only the kinds of contact the member may view.
    const { ability } = req;
    const contactServices: string[] = [];
    if (
      ability?.can('manage', 'all') ||
      ability?.can('View', AbilitySubject.Customer)
    ) {
      contactServices.push('customer');
    }
    if (
      ability?.can('manage', 'all') ||
      ability?.can('View', AbilitySubject.Vendor)
    ) {
      contactServices.push('vendor');
    }
    if (contactServices.length === 0) {
      throw new ForbiddenException(
        `You do not have permission to View ${AbilitySubject.Customer} or ${AbilitySubject.Vendor}`,
      );
    }
    return this.getAutoCompleteService.autocompleteContacts(
      query,
      contactServices,
    );
  }

  @Get(':id')
  @ApiOperation({ summary: 'Get contact by ID (customer or vendor)' })
  @ApiParam({ name: 'id', type: Number, description: 'Contact ID' })
  @ApiResponse({
    status: 200,
    description:
      'Contact details (under "customer" key for form/duplicate use)',
    schema: {
      $ref: getSchemaPath(ContactResponseDto),
    },
  })
  @PermissionCheckedInHandler()
  async getContact(
    @Req() req: AbilityRequest,
    @Param('id', ParseIntPipe) contactId: number,
  ) {
    await this.assertContactAbility(req, contactId, 'View');
    return this.getContactService.getContact(contactId);
  }

  @Patch(':id/activate')
  @ApiOperation({ summary: 'Activate a contact' })
  @ApiParam({ name: 'id', type: 'number', description: 'Contact ID' })
  @PermissionCheckedInHandler()
  async activateContact(
    @Req() req: AbilityRequest,
    @Param('id', ParseIntPipe) contactId: number,
  ) {
    await this.assertContactAbility(req, contactId, 'Edit');
    await this.activateContactService.activateContact(contactId);
    return { id: contactId, activated: true };
  }

  @Patch(':id/inactivate')
  @ApiOperation({ summary: 'Inactivate a contact' })
  @ApiParam({ name: 'id', type: 'number', description: 'Contact ID' })
  @PermissionCheckedInHandler()
  async inactivateContact(
    @Req() req: AbilityRequest,
    @Param('id', ParseIntPipe) contactId: number,
  ) {
    await this.assertContactAbility(req, contactId, 'Edit');
    await this.inactivateContactService.inactivateContact(contactId);
    return { id: contactId, inactivated: true };
  }
}
