import {
  PendingProgressInvoice,
  pendingProgressStore,
  ProgressInvoicingService,
} from './ProgressInvoicing.service';
import { ERRORS } from './Estimates.utils';

describe('ProgressInvoicingService.lockPendingEstimate', () => {
  const trx = {} as any;
  const pending = (amount: number): PendingProgressInvoice => ({
    estimateId: 7,
    percentage: null,
    lines: [{ estimateEntryIndex: 1, invoiceEntryIndex: 1, amount }],
    consumed: false,
  });
  const make = (remaining: number) => {
    const links = {
      getEstimate: jest.fn().mockResolvedValue({ isConvertedToInvoice: false }),
      getLinks: jest.fn().mockResolvedValue([]),
      lineProgress: jest.fn().mockReturnValue([{ index: 1, remaining }]),
    };
    const service = new ProgressInvoicingService(
      links as any,
      {} as any,
      (() => ({})) as any,
    );
    return { links, service };
  };

  it('does nothing outside a progress invoice create', async () => {
    const { links, service } = make(100);
    await expect(service.lockPendingEstimate(trx)).resolves.toBe(false);
    expect(links.getEstimate).not.toHaveBeenCalled();
  });

  it('locks the estimate and its links before the invoice is written', async () => {
    const { links, service } = make(100);
    const p = pending(100);
    await expect(
      pendingProgressStore.run(p, () => service.lockPendingEstimate(trx)),
    ).resolves.toBe(true);
    expect(links.getEstimate).toHaveBeenCalledWith(7, trx, true);
    expect(links.getLinks).toHaveBeenCalledWith(7, trx, true);
    // The onCreated link step still runs afterwards.
    expect(p.consumed).toBe(false);
  });

  it('rejects the create when another invoice already used the remainder', async () => {
    const { service } = make(0);
    await expect(
      pendingProgressStore.run(pending(100), () =>
        service.lockPendingEstimate(trx),
      ),
    ).rejects.toMatchObject({
      errorType: ERRORS.PROGRESS_INVOICE_EXCEEDS_REMAINING,
    });
  });
});
