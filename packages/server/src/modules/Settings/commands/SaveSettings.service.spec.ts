import { events } from '@/common/events/events';
import { SaveSettingsService } from './SaveSettings.service';

const build = (opts: { saveFails?: boolean } = {}) => {
  const log: string[] = [];
  const saveArgs: unknown[] = [];
  const trx = { id: 'trx' };
  let inTx = false;
  const store: any = {
    config: { getMetaConfig: () => ({}) },
    set: jest.fn(),
    save: jest.fn(async (trx: unknown) => {
      log.push('save');
      saveArgs.push(trx);
      if (!inTx) throw new Error('save ran outside the transaction');
      if (opts.saveFails) throw new Error('write failed');
    }),
  };
  const emitter: any = {
    emitAsync: jest.fn(async (name: string) => {
      log.push(`emit:${name}`);
    }),
  };
  // Commit is logged only when the work resolves; a throw is a rollback.
  const uow: any = {
    withTransaction: jest.fn(async (work: any) => {
      inTx = true;
      try {
        await work(trx);
      } finally {
        inTx = false;
      }
      log.push('commit');
    }),
  };
  const service = new SaveSettingsService(() => store, emitter, uow);
  return { service, emitter, log, store, trx, saveArgs };
};

const dto: any = {
  options: [{ group: 'organization', key: 'accounting_basis', value: 'cash' }],
};

describe('SaveSettingsService', () => {
  it('fires the changed event only after the commit', async () => {
    const { service, log, store, trx } = build();
    await service.saveSettings(dto);
    expect(store.save).toHaveBeenCalledWith(trx);
    expect(log).toEqual([
      'save',
      'commit',
      `emit:${events.settings.accountingBasisUpdated}`,
    ]);
  });

  it('rolls back and fires no event when a save fails part way', async () => {
    const { service, emitter, log } = build({ saveFails: true });
    await expect(service.saveSettings(dto)).rejects.toThrow('write failed');
    expect(log).not.toContain('commit');
    expect(emitter.emitAsync).not.toHaveBeenCalled();
  });
});
