import { Injectable } from '@nestjs/common';
import type {
  BankFeedProvider,
  BankFeedProviderInfo,
} from './BankFeedProvider';
import { FileProvider } from './FileProvider';
import { PlaidProvider } from './PlaidProvider';

/** Evenbooks C1: the registered bank-feed providers. Add a new aggregator here. */
@Injectable()
export class BankFeedProviderRegistry {
  constructor(
    private readonly fileProvider: FileProvider,
    private readonly plaidProvider: PlaidProvider,
  ) {}

  public all(): BankFeedProvider[] {
    return [this.fileProvider, this.plaidProvider];
  }

  public file(): FileProvider {
    return this.fileProvider;
  }

  public get(id: string): BankFeedProvider | undefined {
    return this.all().find((p) => p.id === id);
  }

  public describe(): BankFeedProviderInfo[] {
    return this.all().map((p) => ({
      id: p.id,
      label: p.label,
      kind: p.kind,
      enabled: p.isEnabled(),
      note: p.note?.(),
    }));
  }
}
