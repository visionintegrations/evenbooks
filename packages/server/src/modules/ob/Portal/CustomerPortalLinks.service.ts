import { HttpStatus, Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import * as moment from 'moment';
import { ServiceError } from '@/modules/Items/ServiceError';
import { TenancyContext } from '@/modules/Tenancy/TenancyContext.service';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import { Customer } from '@/modules/Customers/models/Customer';
import { PaymentLink } from '@/modules/PaymentLinks/models/PaymentLink';
import { portalBaseUrl } from '../Payments/InvoicePayments.service';
import { CreateInvoiceShareLinkDto } from '../Payments/dtos/Payments.dto';
import { generatePublicToken } from './PublicToken';
import {
  OB_CUSTOMER_PORTAL_LINK_TYPE,
  PORTAL_LINK_DEFAULT_DAYS,
} from './Portal.utils';

/** Evenbooks M7b: create (rotate) and revoke a customer's portal link. 256-bit token, as B2. */
@Injectable()
export class CustomerPortalLinksService {
  constructor(
    private readonly tenancyContext: TenancyContext,
    private readonly configService: ConfigService,

    @Inject(Customer.name)
    private readonly customerModel: TenantModelProxy<typeof Customer>,

    @Inject(PaymentLink.name)
    private readonly paymentLinkModel: typeof PaymentLink,
  ) {}

  private async getCustomer(customerId: number) {
    const customer = await this.customerModel()
      .query()
      .findById(customerId)
      .where('contactService', 'customer');
    if (!customer) {
      throw new ServiceError(
        'CUSTOMER_NOT_FOUND',
        'Customer not found.',
        null,
        HttpStatus.NOT_FOUND,
      );
    }
    return customer;
  }

  async createPortalLink(customerId: number, dto: CreateInvoiceShareLinkDto) {
    const customer = await this.getCustomer(customerId);
    if (!customer.active) {
      throw new ServiceError(
        'PORTAL_CUSTOMER_INACTIVE',
        'Make the customer active before sharing a portal link.',
      );
    }
    const tenant = await this.tenancyContext.getTenant();
    const expiryAt = dto.expiryDate
      ? moment(dto.expiryDate).endOf('day').toDate()
      : moment().add(PORTAL_LINK_DEFAULT_DAYS, 'days').endOf('day').toDate();
    const token = generatePublicToken();
    await this.paymentLinkModel.transaction(async (trx) => {
      await this.paymentLinkModel
        .query(trx)
        .where({
          resourceType: OB_CUSTOMER_PORTAL_LINK_TYPE,
          resourceId: customerId,
          tenantId: tenant.id,
        })
        .delete();
      await this.paymentLinkModel.query(trx).insert({
        linkId: token,
        publicity: 'public',
        expiryAt,
        resourceId: customerId,
        resourceType: OB_CUSTOMER_PORTAL_LINK_TYPE,
        tenantId: tenant.id,
      });
    });
    return {
      token,
      url: `${portalBaseUrl(this.configService)}/portal/${token}`,
      expiresAt: moment(expiryAt).toISOString(),
    };
  }

  /** Removes the customer's portal link (also called when the customer is deactivated or deleted). */
  async revokePortalLink(customerId: number) {
    const tenant = await this.tenancyContext.getTenant();
    await this.paymentLinkModel
      .query()
      .where({
        resourceType: OB_CUSTOMER_PORTAL_LINK_TYPE,
        resourceId: customerId,
        tenantId: tenant.id,
      })
      .delete();
    return { customerId, revoked: true };
  }
}
