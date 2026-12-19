import { events } from '@/common/events/events';
import { SaveSettingsService } from './SaveSettings.service';

const build = (opts: { saveFails?: boolean } = {}) => {
  const log: string[] = [];
  const store: any = {
    config: { getMetaConfig: () => ({}) },
    set: jest.fn(),
    save: jest.fn(async () => {
      log.push('save');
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
      await work({});
      log.push('commit');
    }),
  };
  const service = new SaveSettingsService(() => store, emitter, uow);
  return { service, emitter, log };
};

const dto: any = {
  options: [{ group: 'organization', key: 'accounting_basis', value: 'cash' }],
};

describe('SaveSettingsService', () => {
  it('fires the changed event only after the commit', async () => {
    const { service, log } = build();
    await service.saveSettings(dto);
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
