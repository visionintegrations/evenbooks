import { SystemModel } from '@/modules/System/models/SystemModel';

/** Evenbooks M7a (system DB): provider checkout reference -> tenant and intent, for webhooks. */
export class ObPaymentRoute extends SystemModel {
  id!: number;
  provider!: string;
  providerRef!: string;
  tenantId!: number;
  intentId!: number;
  publicRef!: string;
  createdAt?: Date;

  static get tableName() {
    return 'ob_payment_routes';
  }
}
