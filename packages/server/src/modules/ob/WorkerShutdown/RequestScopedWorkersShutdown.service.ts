import { BeforeApplicationShutdown, Injectable, Logger } from '@nestjs/common';
import { DiscoveryService } from '@nestjs/core';
import { WorkerHost } from '@nestjs/bullmq';

interface ClosableWorker {
  close(): Promise<void>;
}

/**
 * Closes the BullMQ workers of request-scoped processors when the application shuts down.
 *
 * `@nestjs/bullmq` creates each processor's worker on the provider's static instance and closes it in
 * `WorkerHost.onApplicationShutdown`. Nest only calls lifecycle hooks on providers with a static
 * dependency tree, so a `@Processor({ scope: Scope.REQUEST })` never has its worker closed: it keeps
 * pulling jobs from Redis after `app.close()`. In production that abandons in-flight jobs on a graceful
 * shutdown; in the e2e suite (one Nest app per spec file, one process, one Redis) the stale workers of
 * earlier spec files took jobs meant for the live app and failed them.
 */
@Injectable()
export class RequestScopedWorkersShutdown implements BeforeApplicationShutdown {
  private readonly logger = new Logger(RequestScopedWorkersShutdown.name);

  constructor(private readonly discovery: DiscoveryService) {}

  async beforeApplicationShutdown(): Promise<void> {
    const workers = this.discovery
      .getProviders()
      .filter((wrapper) => !wrapper.isDependencyTreeStatic())
      .map((wrapper) => wrapper.instance)
      .filter(
        (instance): instance is WorkerHost => instance instanceof WorkerHost,
      )
      // `worker` throws when the worker was never created; read the backing field instead.
      .map(
        (instance) =>
          (instance as unknown as { _worker?: ClosableWorker })._worker,
      )
      .filter((worker): worker is ClosableWorker => !!worker);

    const results = await Promise.allSettled(workers.map((w) => w.close()));
    for (const result of results) {
      if (result.status === 'rejected') {
        this.logger.warn(
          `Could not close a queue worker: ${String(result.reason)}`,
        );
      }
    }
  }
}
