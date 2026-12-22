import { ReconciliationLinksService } from './ReconciliationLinks.service';

/** Records the order of the reads; `result` is what the query resolves to. */
const model = (name: string, result: any, calls: string[]) =>
  (() => ({
    query: () => {
      const q: any = {};
      let locked = '';
      for (const m of ['where', 'whereIn', 'select', 'orderBy', 'first']) {
        q[m] = () => q;
      }
      q.forUpdate = () => {
        locked = ' locked';
        return q;
      };
      q.then = (res: any, rej: any) => {
        calls.push(name + locked);
        return Promise.resolve(result).then(res, rej);
      };
      return q;
    },
  })) as any;

describe('ReconciliationLinksService.findReconciliationId', () => {
  it('locks the reconciliations in progress before it reads the finished links', async () => {
    const calls: string[] = [];
    const svc = new ReconciliationLinksService(
      model('links', { reconciliationId: 7 }, calls),
      model('drafts', [], calls),
      model('ledger', [{ accountId: 10 }], calls),
    );
    await expect(
      svc.findReconciliationId('BankDeposit', 5, {} as any),
    ).resolves.toBe(7);
    expect(calls).toEqual(['ledger', 'drafts locked', 'links locked']);
  });
});
