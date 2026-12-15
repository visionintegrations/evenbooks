import 'reflect-metadata';
import { EVENT_LISTENER_METADATA } from '@nestjs/event-emitter/dist/constants';
import { events } from '@/common/events/events';
import { FxSiblingPaymentsSubscriber } from './FxSiblingPayments.subscriber';

/**
 * Evenbooks M8-FX R3: a failed sibling re-post must fail the engine
 * transaction, never be swallowed (A/R or A/P would be left stale).
 */
const listeners = () => {
  const proto = FxSiblingPaymentsSubscriber.prototype as any;
  return Object.getOwnPropertyNames(proto).flatMap((name) =>
    (Reflect.getMetadata(EVENT_LISTENER_METADATA, proto[name]) ?? []).map(
      (m: any) => ({ name, event: m.event, options: m.options }),
    ),
  );
};

describe('FxSiblingPaymentsSubscriber listeners', () => {
  it('listens to payment create/edit/delete and invoice write-off/cancel', () => {
    expect(listeners().map((l) => l.event)).toEqual(
      expect.arrayContaining([
        events.paymentReceive.onCreated,
        events.paymentReceive.onEdited,
        events.paymentReceive.onDeleted,
        events.billPayment.onCreated,
        events.billPayment.onEdited,
        events.billPayment.onDeleted,
        events.saleInvoice.onWrittenoff,
        events.saleInvoice.onWrittenoffCanceled,
      ]),
    );
  });

  it('every handler rethrows (suppressErrors: false)', () => {
    const all = listeners();
    expect(all.length).toBeGreaterThanOrEqual(8);
    for (const l of all) {
      expect({
        name: l.name,
        suppressErrors: l.options?.suppressErrors,
      }).toEqual({ name: l.name, suppressErrors: false });
    }
  });
});
