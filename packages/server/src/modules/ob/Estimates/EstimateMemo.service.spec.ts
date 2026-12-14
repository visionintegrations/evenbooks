import { EstimateMemoService } from './EstimateMemo.service';

/** A chainable stand-in for an Objection query builder that records the terminal call. */
const queryStub = (result: unknown) => {
  const calls: { method: string; args: unknown[] }[] = [];
  const q: any = {};
  for (const method of ['findById', 'where']) {
    q[method] = jest.fn((...args: unknown[]) => {
      calls.push({ method, args });
      return q;
    });
  }
  for (const method of ['findOne', 'insert', 'patch', 'delete']) {
    q[method] = jest.fn((...args: unknown[]) => {
      calls.push({ method, args });
      return Promise.resolve(result);
    });
  }
  return { q, calls };
};

describe('EstimateMemoService', () => {
  const make = ({
    estimate = { id: 7 },
    existing = null as null | { id: number; memo: string },
  } = {}) => {
    const estimateQuery = queryStub(undefined);
    estimateQuery.q.findById = jest.fn(() => Promise.resolve(estimate));
    const memoQuery = queryStub(existing);
    const memoModel = { query: jest.fn(() => memoQuery.q) };
    const service = new EstimateMemoService(
      (() => ({ query: () => estimateQuery.q })) as any,
      (() => memoModel) as any,
    );
    return { service, memo: memoQuery.q, memoCalls: memoQuery.calls };
  };

  it('creates a memo row when none exists, trimming the text', async () => {
    const { service, memo } = make();
    await expect(service.setMemo(7, '  call first  ')).resolves.toEqual({
      estimateId: 7,
      memo: 'call first',
    });
    expect(memo.insert).toHaveBeenCalledWith({
      estimateId: 7,
      memo: 'call first',
    });
    expect(memo.patch).not.toHaveBeenCalled();
  });

  it('updates the existing memo row', async () => {
    const { service, memo } = make({ existing: { id: 3, memo: 'old' } });
    await expect(service.setMemo(7, 'new text')).resolves.toEqual({
      estimateId: 7,
      memo: 'new text',
    });
    expect(memo.findById).toHaveBeenCalledWith(3);
    expect(memo.patch).toHaveBeenCalledWith({ memo: 'new text' });
    expect(memo.insert).not.toHaveBeenCalled();
  });

  it('clears the memo by deleting its row when the text is blank', async () => {
    const { service, memo } = make({ existing: { id: 3, memo: 'old' } });
    await expect(service.setMemo(7, '   ')).resolves.toEqual({
      estimateId: 7,
      memo: '',
    });
    expect(memo.findById).toHaveBeenCalledWith(3);
    expect(memo.delete).toHaveBeenCalled();
    expect(memo.insert).not.toHaveBeenCalled();
    expect(memo.patch).not.toHaveBeenCalled();
  });

  it('does nothing when clearing a memo that does not exist', async () => {
    const { service, memo } = make();
    await expect(service.setMemo(7, null)).resolves.toEqual({
      estimateId: 7,
      memo: '',
    });
    expect(memo.delete).not.toHaveBeenCalled();
    expect(memo.insert).not.toHaveBeenCalled();
  });

  it('reads the memo, or an empty string when there is none', async () => {
    await expect(
      make({ existing: { id: 3, memo: 'call first' } }).service.getMemo(7),
    ).resolves.toEqual({ estimateId: 7, memo: 'call first' });
    await expect(make().service.getMemo(7)).resolves.toEqual({
      estimateId: 7,
      memo: '',
    });
  });

  it('returns 404 for an unknown estimate and writes nothing', async () => {
    const { service, memo } = make({ estimate: null as any });
    await expect(service.setMemo(99, 'x')).rejects.toMatchObject({
      errorType: 'SALE_ESTIMATE_NOT_FOUND',
      httpStatus: 404,
    });
    await expect(service.getMemo(99)).rejects.toMatchObject({
      errorType: 'SALE_ESTIMATE_NOT_FOUND',
    });
    expect(memo.findOne).not.toHaveBeenCalled();
    expect(memo.insert).not.toHaveBeenCalled();
  });
});
