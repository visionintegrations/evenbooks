import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Job } from 'bullmq';
import { Scope, Inject } from '@nestjs/common';
import { ClsService, UseCls } from 'nestjs-cls';
import axios, { AxiosError } from 'axios';
import * as http from 'http';
import * as https from 'https';
import { WebhookDeliveryQueue } from '../constants';
import { WebhookDeliveryQueueJobPayload } from '../Webhooks.types';
import { WebhookSignatureService } from '../WebhookSignature.service';
import { Webhook } from '../models/Webhook.model';
import { WebhookDelivery } from '../models/WebhookDelivery.model';
import { TenantModelProxy } from '@/modules/System/models/TenantBaseModel';
import {
  isAllowedWebhookHeader,
  parseWebhookUrl,
  truncateStoredBody,
  webhookSafeLookup,
  WEBHOOK_MAX_RESPONSE_BYTES,
  WEBHOOK_TIMEOUT_MS,
} from '@/modules/ob/common/webhookTarget';

// Evenbooks: every connection re-checks the resolved address (see webhookTarget.ts).
const webhookHttpAgent = new http.Agent({ lookup: webhookSafeLookup as any });
const webhookHttpsAgent = new https.Agent({
  lookup: webhookSafeLookup as any,
});

@Processor({
  name: WebhookDeliveryQueue,
  scope: Scope.REQUEST,
})
export class WebhookDeliveryProcessor extends WorkerHost {
  constructor(
    private readonly webhookSignatureService: WebhookSignatureService,
    @Inject(Webhook.name)
    private readonly webhookModel: TenantModelProxy<typeof Webhook>,
    @Inject(WebhookDelivery.name)
    private readonly webhookDeliveryModel: TenantModelProxy<
      typeof WebhookDelivery
    >,
    private readonly clsService: ClsService,
  ) {
    super();
  }

  @UseCls()
  async process(job: Job<WebhookDeliveryQueueJobPayload>) {
    const { webhookId, payload, organizationId, deliveryId } = job.data;

    this.clsService.set('organizationId', organizationId);

    const webhook = await this.webhookModel().query().findById(webhookId);
    if (!webhook || !webhook.isActive) {
      return;
    }

    const body = JSON.stringify(payload);
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
    };

    if (webhook.secret) {
      headers['X-Webhook-Signature'] =
        this.webhookSignatureService.generateSignature(body, webhook.secret);
    }

    if (webhook.headers) {
      for (const h of webhook.headers) {
        if (isAllowedWebhookHeader(h.param_name, h.param_value)) {
          headers[h.param_name] = h.param_value;
        }
      }
    }

    let responseStatus: number | null = null;
    let responseBody: string | null = null;
    let errorMessage: string | null = null;
    let deliveredAt: Date | null = null;

    try {
      // Evenbooks: URL rules (https unless allowed), no redirects, bounded time and size.
      const target = parseWebhookUrl(webhook.url);
      const response = await axios.request({
        url: target.toString(),
        method: webhook.method,
        headers,
        data: body,
        timeout: WEBHOOK_TIMEOUT_MS,
        // The timeout above covers waiting for a response; this caps the whole delivery.
        signal: AbortSignal.timeout(WEBHOOK_TIMEOUT_MS),
        maxRedirects: 0,
        maxBodyLength: Infinity,
        maxContentLength: WEBHOOK_MAX_RESPONSE_BYTES,
        responseType: 'text',
        transitional: { forcedJSONParsing: false },
        proxy: false,
        httpAgent: webhookHttpAgent,
        httpsAgent: webhookHttpsAgent,
      });
      responseStatus = response.status;
      responseBody = truncateStoredBody(response.data);
      deliveredAt = new Date();
    } catch (error) {
      const axiosError = error as AxiosError;
      if (axiosError.response) {
        responseStatus = axiosError.response.status;
        responseBody = truncateStoredBody(axiosError.response.data);
      }
      errorMessage = String(axiosError.message ?? error).slice(0, 500);
      throw error;
    } finally {
      await this.webhookDeliveryModel()
        .query()
        .findById(deliveryId)
        .patch({
          responseStatus,
          responseBody,
          attemptCount: job.attemptsMade + 1,
          errorMessage,
          deliveredAt,
        });
    }
  }
}
