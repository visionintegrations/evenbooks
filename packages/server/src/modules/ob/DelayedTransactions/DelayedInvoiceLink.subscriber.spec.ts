import { DelayedInvoiceLinkSubscriber } from './DelayedInvoiceLink.subscriber';

/**
 * Fake ObDelayedTransaction model: records which trx each query ran on, answers the
 * "linked to invoice" lookup, and records the re-open patch.
 */
function fakeModel(
  linked: Record<number, number[]>,
  opts: { failPatch?: Error } = {},
) {
  const log: Array<{ op: string; trx: unknown; arg?: unknown }> = [];
  const model = () => ({
    query: (trx: unknown) => {
      const state: { invoiceId?: number; ids?: number[] } = {};
      const builder: any = {
        where: (col: string, val: number) => {
          if (col === 'invoice_id') state.invoiceId = val;
          return builder;
        },
        whereIn: (_col: string, ids: number[]) => {
          state.ids = ids;
          return builder;
        },
        forUpdate: async () => {
          log.push({ op: 'lock', trx, arg: state.invoiceId });
          return (linked[state.invoiceId as number] || []).map((id) => ({
            id,
          }));
        },
        patch: async (values: unknown) => {
          log.push({ op: 'patch', trx, arg: { ids: state.ids, values } });
          if (opts.failPatch) throw opts.failPatch;
          return state.ids?.length ?? 0;
        },
      };
      return builder;
    },
  });
  return { model, log };
}

const trx = { name: 'event-trx' } as any;

describe('DelayedInvoiceLinkSubscriber re-open (B3 + A1)', () => {
  it('ignores a voided document that is not an invoice', async () => {
    const { model, log } = fakeModel({ 7: [1, 2] });
    const sub = new DelayedInvoiceLinkSubscriber(model as any);
    await sub.onVoided({
      descriptor: { type: 'Bill' },
      documentId: 7,
      trx,
    } as any);
    expect(log).toEqual([]);
  });

  it('re-opens the delayed docs of a voided invoice on the event trx', async () => {
    const { model, log } = fakeModel({ 7: [1, 2], 8: [3] });
    const sub = new DelayedInvoiceLinkSubscriber(model as any);
    await sub.onVoided({
      descriptor: { type: 'SaleInvoice' },
      documentId: 7,
      trx,
    } as any);
    expect(log).toEqual([
      { op: 'lock', trx, arg: 7 },
      {
        op: 'patch',
        trx,
        arg: {
          ids: [1, 2],
          values: { status: 'open', invoiceId: null, closedAt: null },
        },
      },
    ]);
    expect(log.every((l) => l.trx === trx)).toBe(true);
  });

  it('propagates an error thrown while re-opening', async () => {
    const boom = new Error('patch failed');
    const { model } = fakeModel({ 7: [1] }, { failPatch: boom });
    const sub = new DelayedInvoiceLinkSubscriber(model as any);
    await expect(
      sub.onVoided({
        descriptor: { type: 'SaleInvoice' },
        documentId: 7,
        trx,
      } as any),
    ).rejects.toBe(boom);
  });

  it('does nothing when a voided invoice pulled no delayed docs', async () => {
    const { model, log } = fakeModel({});
    const sub = new DelayedInvoiceLinkSubscriber(model as any);
    await sub.onVoided({
      descriptor: { type: 'SaleInvoice' },
      documentId: 7,
      trx,
    } as any);
    expect(log).toEqual([{ op: 'lock', trx, arg: 7 }]);
  });

  it('re-opens the delayed docs of a deleted (draft) invoice on the delete trx', async () => {
    const { model, log } = fakeModel({ 5: [4] });
    const sub = new DelayedInvoiceLinkSubscriber(model as any);
    await sub.onDeleting({ saleInvoiceId: 5, trx } as any);
    expect(log).toEqual([
      { op: 'lock', trx, arg: 5 },
      {
        op: 'patch',
        trx,
        arg: {
          ids: [4],
          values: { status: 'open', invoiceId: null, closedAt: null },
        },
      },
    ]);
  });
});
