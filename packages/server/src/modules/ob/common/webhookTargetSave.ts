import { BadRequestException } from '@nestjs/common';
import {
  assertWebhookHeadersAllowed,
  assertWebhookUrlAllowed,
  WebhookTargetError,
} from './webhookTarget';

/**
 * Evenbooks: validates a webhook's URL and custom headers before it is saved.
 * Turns rule failures into a 400 with a plain message.
 */
export async function assertWebhookTargetForSave(dto: {
  url?: string;
  headers?: Array<{ param_name: string; param_value: string }>;
}): Promise<void> {
  try {
    if (dto.url !== undefined) await assertWebhookUrlAllowed(dto.url);
    if (dto.headers !== undefined) assertWebhookHeadersAllowed(dto.headers);
  } catch (error) {
    if (error instanceof WebhookTargetError) {
      throw new BadRequestException(error.message);
    }
    throw error;
  }
}
