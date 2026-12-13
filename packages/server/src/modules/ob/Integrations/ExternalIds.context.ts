import { AsyncLocalStorage } from 'node:async_hooks';
import type { ExternalIdKey } from './ExternalIds.service';

/** The link an upsert's engine create should insert from its `onCreated` event. */
export interface PendingLink {
  key: ExternalIdKey;
  /** The claim row this upsert owns; the `onCreated` subscriber fills it. */
  claimId: number;
  claimToken: string;
  linked: boolean;
}

export const pendingLinkStore = new AsyncLocalStorage<PendingLink>();
