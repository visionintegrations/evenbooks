import { EstimateLinksService } from './EstimateLinks.service';

/** Chainable query-builder fake that records lock/write calls in `calls`. */
function makeModels(links: Array<{ estimateId: number; kind: string }>) {
  const calls: string[] = [];
  const wheres: Record<string, unknown[]> = {};
  const builder = (name: string, result: unknown) => {
    const b: any = {};
    for (const m of ['where', 'whereIn', 'orderBy', 'findById']) {
      b[m] = jest.fn((...args: unknown[]) => {
        (wheres[name] ||= []).push([m, ...args]);
        return b;
      });
    }
    b.forUpdate = jest.fn(() => {
      calls.push(`${name}.forUpdate`);
      return b;
    });
    b.delete = jest.fn(() => {
      calls.push(`${name}.delete`);
      return Promise.resolve(1);
    });
    b.patch = jest.fn(() => {
      calls.push(`${name}.patch`);
      return Promise.resolve(1);
    });
    b.then = (res: any, rej: any) => Promise.resolve(result).then(res, rej);
    return b;
  };
  const model = (name: string, result: unknown = []) =>
    (() => ({ query: jest.fn(() => builder(name, result)) })) as any;
  return {
    calls,
    wheres,
    estimate: model('estimate'),
    link: model('link', links),
    line: model('line'),
  };
}

function makeService(links: Array<{ estimateId: number; kind: string }>) {
  const m = makeModels(links);
  const service = new EstimateLinksService(
    {} as any,
    {} as any,
    m.estimate,
    (() => ({})) as any,
    m.link,
    m.line,
    (() => ({})) as any,
  );
  jest.spyOn(service, 'tablesReady').mockResolvedValue(true);
  const sync = jest
    .spyOn(service, 'syncConversion')
    .mockImplementation(async (id) => {
      m.calls.push(`sync:${id}`);
    });
  return { service, sync, ...m };
}

const trx = {} as any;

describe('EstimateLinksService.removeInvoiceLinks', () => {
  it('locks the affected estimates before deleting the link rows', async () => {
    const { service, calls, wheres } = makeService([
      { estimateId: 9, kind: 'progress' },
      { estimateId: 4, kind: 'progress' },
      { estimateId: 9, kind: 'progress' },
    ]);
    await service.removeInvoiceLinks(55, trx);
    expect(calls).toEqual([
      'estimate.forUpdate',
      'line.delete',
      'link.delete',
      'sync:9',
      'sync:4',
      'sync:9',
    ]);
    // One lock statement over the distinct estimate ids, in id order.
    expect(wheres.estimate).toContainEqual(['whereIn', 'id', [4, 9]]);
    expect(wheres.estimate).toContainEqual(['orderBy', 'id']);
  });

  it('does nothing when the invoice has no links', async () => {
    const { service, calls } = makeService([]);
    await service.removeInvoiceLinks(55, trx);
    expect(calls).toEqual([]);
  });
});

describe('EstimateLinksService.releaseVoidedInvoice', () => {
  it('removes the links, re-syncs progress estimates and clears the converted link', async () => {
    const { service, calls, wheres } = makeService([
      { estimateId: 3, kind: 'progress' },
    ]);
    await service.releaseVoidedInvoice(77, trx);
    expect(calls).toEqual([
      'estimate.forUpdate',
      'line.delete',
      'link.delete',
      'sync:3',
      'estimate.patch',
    ]);
    expect(wheres.estimate).toContainEqual([
      'where',
      { convertedToInvoiceId: 77 },
    ]);
  });

  it('clears an upstream (full) conversion without re-syncing it', async () => {
    const { service, calls } = makeService([{ estimateId: 3, kind: 'full' }]);
    await service.releaseVoidedInvoice(77, trx);
    expect(calls).toEqual([
      'estimate.forUpdate',
      'line.delete',
      'link.delete',
      'estimate.patch',
    ]);
  });

  it('skips tenants built before the link tables existed', async () => {
    const { service, calls } = makeService([{ estimateId: 3, kind: 'full' }]);
    (service.tablesReady as jest.Mock).mockResolvedValue(false);
    await service.releaseVoidedInvoice(77, trx);
    expect(calls).toEqual([]);
  });
});
