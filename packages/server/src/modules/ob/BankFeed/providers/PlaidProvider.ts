import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { AggregatorBankFeedProvider } from './BankFeedProvider';

/**
 * The engine's Plaid integration (modules/BankingPlaid) seen through the seam. It stays off unless an
 * operator sets BANK_FEED_ENABLED and the aggregator keys; syncing is the engine's own job.
 */
@Injectable()
export class PlaidProvider implements AggregatorBankFeedProvider {
  readonly id = 'plaid';
  readonly label = 'Live bank feed (Plaid)';
  readonly kind = 'aggregator' as const;

  constructor(private readonly config: ConfigService) {}

  isEnabled() {
    return (
      !!this.config.get('bankfeed.enabled') &&
      !!this.config.get('plaid.clientId')
    );
  }

  note() {
    return this.isEnabled()
      ? undefined
      : 'Off. An operator needs an aggregator account and keys (BANK_FEED_ENABLED, PLAID_*).';
  }
}
