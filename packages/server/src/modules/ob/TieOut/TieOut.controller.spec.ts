import { ForbiddenException } from '@nestjs/common';
import { ObTieOutController } from './TieOut.controller';

const ability = (allowed: string[]) => ({
  can: (action: string, subject: string) =>
    allowed.includes(`${action}:${subject}`),
});

const make = () => {
  const service: any = {
    createRun: jest.fn(async (x) => ({ ok: true, ...x })),
    reportOf: jest.fn(async () => 'balance-sheet'),
    getRun: jest.fn(),
    updateMappings: jest.fn(async () => ({ ok: true })),
    listRuns: jest.fn(async (allowed) => ({ allowed })),
    deleteRun: jest.fn(),
  };
  return { service, controller: new ObTieOutController(service) };
};

const code = async (p: Promise<unknown>) => {
  try {
    await p;
  } catch (e: any) {
    return e instanceof ForbiddenException ? 'FORBIDDEN' : e.errorType;
  }
  return null;
};

describe('M3 tie-out controller', () => {
  const RUN_WRITER = ['Create:ManualJournal', 'Edit:ManualJournal'];
  const tbReader: any = {
    ability: ability(['read-trial-balance-sheet:Report', ...RUN_WRITER]),
    body: {},
  };
  const tbReadOnly: any = {
    ability: ability(['read-trial-balance-sheet:Report']),
    body: {},
  };

  it('needs the report read permission for the picked report', async () => {
    const { controller } = make();
    const file: any = { buffer: Buffer.from('x'), originalname: 'tb.csv' };
    expect(
      await code(
        Promise.resolve().then(() =>
          controller.createRun(file, { report: 'balance-sheet' }, tbReader),
        ),
      ),
    ).toBe('FORBIDDEN');
    await expect(
      controller.createRun(
        file,
        { report: 'trial-balance', as_of: '2026-03-31' },
        tbReader,
      ),
    ).resolves.toMatchObject({ report: 'trial-balance', asOf: '2026-03-31' });
  });

  it('rejects unknown reports, missing files, wrong extensions and oversized uploads', async () => {
    const { controller } = make();
    const run = (file: any, body: any) =>
      Promise.resolve().then(() => controller.createRun(file, body, tbReader));
    expect(await code(run(undefined, { report: 'cash-flow' }))).toBe(
      'TIEOUT_REPORT_UNKNOWN',
    );
    expect(await code(run(undefined, { report: 'trial-balance' }))).toBe(
      'TIEOUT_FILE_REQUIRED',
    );
    expect(
      await code(
        run(
          { buffer: Buffer.from('x'), originalname: 'tb.pdf' },
          { report: 'trial-balance' },
        ),
      ),
    ).toBe('TIEOUT_FILE_TYPE');
    expect(
      await code(
        run(
          {
            buffer: Buffer.alloc(10 * 1024 * 1024 + 1),
            originalname: 'tb.csv',
          },
          { report: 'trial-balance' },
        ),
      ),
    ).toBe('TIEOUT_FILE_TOO_LARGE');
  });

  it('accepts a JSON content body', async () => {
    const { controller, service } = make();
    await controller.createRun(
      undefined,
      { report: 'trial-balance', content: 'a,b', file_name: 'x.csv' },
      tbReader,
    );
    expect(service.createRun.mock.calls[0][0].buffer.toString()).toBe('a,b');
  });

  it('checks the run report on read and needs edit rights to save mappings as external ids', async () => {
    const { controller } = make();
    expect(await code(controller.getRun(1, tbReader))).toBe('FORBIDDEN');
    const bsRunWriter: any = {
      ability: ability([
        'read-balance-sheet:Report',
        'Create:ManualJournal',
        'Edit:ManualJournal',
      ]),
    };
    expect(
      await code(
        controller.updateMappings(
          1,
          { lines: [], save_as_external_id: true },
          bsRunWriter,
        ),
      ),
    ).toBe('FORBIDDEN');
    const bsEditor: any = {
      ability: ability([
        'read-balance-sheet:Report',
        'Edit:Account',
        'Create:ManualJournal',
        'Edit:ManualJournal',
      ]),
    };
    await expect(
      controller.updateMappings(
        1,
        { lines: [{ qboKey: 'r6', accountId: 4 }], save_as_external_id: true },
        bsEditor,
      ),
    ).resolves.toEqual({ ok: true });
  });

  it('lists only reports the user may view', async () => {
    const { controller } = make();
    await expect(
      controller.listRuns(undefined, undefined, tbReader),
    ).resolves.toEqual({ allowed: ['trial-balance'] });
    expect(
      await code(
        Promise.resolve().then(() =>
          controller.listRuns(undefined, undefined, {
            ability: ability([]),
          } as any),
        ),
      ),
    ).toBe('FORBIDDEN');
  });
  it('needs more than report read to delete a saved run', async () => {
    const { controller, service } = make();
    const bsReader: any = { ability: ability(['read-balance-sheet:Report']) };
    expect(await code(controller.deleteRun(1, bsReader))).toBe('FORBIDDEN');
    const bsEditOnly: any = {
      ability: ability(['read-balance-sheet:Report', 'Edit:ManualJournal']),
    };
    expect(await code(controller.deleteRun(1, bsEditOnly))).toBe('FORBIDDEN');
    expect(service.deleteRun).not.toHaveBeenCalled();
    const bsManager: any = {
      ability: ability([
        'read-balance-sheet:Report',
        'Create:ManualJournal',
        'Edit:ManualJournal',
      ]),
    };
    await controller.deleteRun(1, bsManager);
    expect(service.deleteRun).toHaveBeenCalledWith(1);
  });

  it('needs Create + Edit on manual journals to re-map a saved run', async () => {
    const { controller, service } = make();
    const bsReadOnly: any = { ability: ability(['read-balance-sheet:Report']) };
    expect(
      await code(
        controller.updateMappings(
          1,
          { lines: [{ qbo_key: 'r6', account_id: 4 }] },
          bsReadOnly,
        ),
      ),
    ).toBe('FORBIDDEN');
    expect(service.updateMappings).not.toHaveBeenCalled();
    const bsRunWriter: any = {
      ability: ability([
        'read-balance-sheet:Report',
        'Create:ManualJournal',
        'Edit:ManualJournal',
      ]),
    };
    await expect(
      controller.updateMappings(
        1,
        { lines: [{ qbo_key: 'r6', account_id: 4 }] },
        bsRunWriter,
      ),
    ).resolves.toEqual({ ok: true });
    expect(service.updateMappings).toHaveBeenCalledWith(1, {
      save_as_external_id: false,
      lines: [{ qbo_key: 'r6', account_id: 4, contact_id: undefined }],
    });
  });

  it('needs Create + Edit on manual journals to create a run', async () => {
    const { controller, service } = make();
    const file: any = { buffer: Buffer.from('x'), originalname: 'tb.csv' };
    expect(
      await code(
        Promise.resolve().then(() =>
          controller.createRun(file, { report: 'trial-balance' }, tbReadOnly),
        ),
      ),
    ).toBe('FORBIDDEN');
    expect(service.createRun).not.toHaveBeenCalled();
  });
});
