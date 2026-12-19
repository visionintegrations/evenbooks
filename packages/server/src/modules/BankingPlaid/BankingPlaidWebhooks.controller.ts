import {
  BadRequestException,
  Body,
  Controller,
  Headers,
  HttpCode,
  Logger,
  Post,
  RawBodyRequest,
  Req,
} from '@nestjs/common';
import { Request } from 'express';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import { PlaidWebhookDto } from './dtos/PlaidItem.dto';
import { PlaidApplication } from './PlaidApplication';
import { PublicRoute } from '../Auth/guards/jwt.guard';
import { SetupPlaidItemTenantService } from './command/SetupPlaidItemTenant.service';
import { HeldWebhooksService } from '@/modules/ob/TenantSuspension/HeldWebhooks.service';
import {
  HELD_PLAID_SOURCE,
  HeldPlaidWebhook,
} from './types/BankingPlaid.types';
import { PlaidWebhookVerificationService } from './PlaidWebhookVerification.service';

@Controller('banking/plaid')
@ApiTags('banking-plaid')
@PublicRoute()
export class BankingPlaidWebhooksController {
  private readonly logger = new Logger(BankingPlaidWebhooksController.name);

  constructor(
    private readonly plaidApplication: PlaidApplication,
    private readonly setupPlaidItemTenantService: SetupPlaidItemTenantService,
    private readonly verificationService: PlaidWebhookVerificationService,
    private readonly heldWebhooks: HeldWebhooksService,
  ) {}

  @Post('webhooks')
  @HttpCode(200)
  @ApiOperation({ summary: 'Listen to Plaid webhooks' })
  async webhooks(
    @Req() req: RawBodyRequest<Request>,
    @Headers('plaid-verification') verification: string,
    @Body() { itemId, webhookType, webhookCode }: PlaidWebhookDto,
  ) {
    try {
      await this.verificationService.verifyWebhook(req.rawBody, verification);
    } catch (err) {
      this.logger.warn(`Plaid webhook verification failed: ${err.message}`);
      throw new BadRequestException('Invalid Plaid webhook signature');
    }
    return this.setupPlaidItemTenantService.setupPlaidTenant(
      itemId,
      async (tenantId) => {
        // Evenbooks: a notice without data, so a suspended company keeps one of
        // each kind per connection. Applied later, it fetches what is new then.
        const payload: HeldPlaidWebhook = { itemId, webhookType, webhookCode };
        const held = await this.heldWebhooks.hold({
          tenantId,
          source: HELD_PLAID_SOURCE,
          eventId: `${itemId}:${webhookType}:${webhookCode}`,
          orderKey: `${HELD_PLAID_SOURCE}:${itemId}`,
          occurredAt: new Date(),
          payload,
          unordered: true,
        });
        if (held) return;
        return this.plaidApplication.webhooks(itemId, webhookType, webhookCode);
      },
    );
  }
}
