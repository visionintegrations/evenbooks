import { WorkerHost } from '@nestjs/bullmq';
import { DiscoveryService } from '@nestjs/core';
import { RequestScopedWorkersShutdown } from './RequestScopedWorkersShutdown.service';

class FakeProcessor extends WorkerHost {
  async process(): Promise<void> {}
}

const processorWith = (worker?: { close: jest.Mock }) => {
  const instance = new FakeProcessor();
  if (worker) (instance as any)._worker = worker;
  return instance;
};

const wrapper = (instance: unknown, isStatic: boolean) => ({
  instance,
  isDependencyTreeStatic: () => isStatic,
});

const build = (wrappers: unknown[]) =>
  new RequestScopedWorkersShutdown({
    getProviders: () => wrappers,
  } as unknown as DiscoveryService);

describe('RequestScopedWorkersShutdown', () => {
  it('closes the worker of a request-scoped processor (Nest skips its own shutdown hook)', async () => {
    const worker = { close: jest.fn().mockResolvedValue(undefined) };
    await build([
      wrapper(processorWith(worker), false),
    ]).beforeApplicationShutdown();

    expect(worker.close).toHaveBeenCalledTimes(1);
  });

  it('leaves static processors to their own onApplicationShutdown', async () => {
    const worker = { close: jest.fn().mockResolvedValue(undefined) };
    await build([
      wrapper(processorWith(worker), true),
    ]).beforeApplicationShutdown();

    expect(worker.close).not.toHaveBeenCalled();
  });

  it('ignores non-processors and processors whose worker never started', async () => {
    await expect(
      build([
        wrapper({ some: 'provider' }, false),
        wrapper(processorWith(), false),
        wrapper(undefined, false),
      ]).beforeApplicationShutdown(),
    ).resolves.toBeUndefined();
  });

  it('closes every worker even when one close fails', async () => {
    const failing = { close: jest.fn().mockRejectedValue(new Error('boom')) };
    const ok = { close: jest.fn().mockResolvedValue(undefined) };
    await build([
      wrapper(processorWith(failing), false),
      wrapper(processorWith(ok), false),
    ]).beforeApplicationShutdown();

    expect(failing.close).toHaveBeenCalled();
    expect(ok.close).toHaveBeenCalled();
  });
});
