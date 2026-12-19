import { UnrecoverableError } from 'bullmq';
import { ServiceError } from '@/modules/Items/ServiceError';
import { DeleteWorkspaceProcessor } from './DeleteWorkspace.processor';

describe('a deletion job that fails', () => {
  const run = async (
    error: Error | null,
    job: { attemptsMade: number; opts: { attempts?: number } },
  ) => {
    const release = jest.fn();
    const reportLeftDatabase = jest.fn();
    const processor = new DeleteWorkspaceProcessor(
      {
        deleteWorkspace: async () => {
          if (error) throw error;
        },
      } as any,
      { set: jest.fn() } as any,
      { release, reportLeftDatabase } as any,
    );
    // Without the decorator, which needs an app.
    const process = processor.process.bind(processor);
    const data = { organizationId: 'org', userId: 1 };
    const failure = await process({ id: '1', data, ...job } as any).then(
      () => null,
      (thrown: Error) => thrown,
    );
    // Both or neither.
    expect(reportLeftDatabase.mock.calls).toEqual(
      release.mock.calls.length ? [[data]] : [],
    );
    return { failure, released: release.mock.calls };
  };

  beforeEach(() => {
    jest.spyOn(console, 'log').mockImplementation();
    jest.spyOn(console, 'error').mockImplementation();
  });
  afterEach(() => jest.restoreAllMocks());

  it.each([
    ['the only attempt', new Error('x'), { attemptsMade: 0, opts: {} }],
    ['the last', new Error('x'), { attemptsMade: 2, opts: { attempts: 3 } }],
    [
      'one that is not tried again',
      new UnrecoverableError('x'),
      { attemptsMade: 0, opts: { attempts: 3 } },
    ],
  ])('gives the company back after %s', async (_name, error, job) => {
    expect(await run(error, job)).toEqual({
      failure: error,
      released: [['org']],
    });
  });

  it('keeps it while another attempt follows', async () => {
    const job = { attemptsMade: 0, opts: { attempts: 3 } };
    const error = new Error('x');
    expect(await run(error, job)).toEqual({ failure: error, released: [] });
  });

  it('does not try again after a refusal, and gives it back at once', async () => {
    const job = { attemptsMade: 0, opts: { attempts: 5 } };
    const { failure, released } = await run(new ServiceError('REFUSED'), job);
    expect(failure).toBeInstanceOf(UnrecoverableError);
    expect(failure?.message).toBe('REFUSED');
    expect(released).toEqual([['org']]);
  });

  it('has nothing to give back after a deletion', async () => {
    const job = { attemptsMade: 0, opts: {} };
    expect(await run(null, job)).toEqual({ failure: null, released: [] });
  });
});
