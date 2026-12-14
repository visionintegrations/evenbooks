import { Module } from '@nestjs/common';
import { DiscoveryModule } from '@nestjs/core';
import { RequestScopedWorkersShutdown } from './RequestScopedWorkersShutdown.service';

/** Evenbooks: closes request-scoped BullMQ workers on shutdown (see the service). */
@Module({
  imports: [DiscoveryModule],
  providers: [RequestScopedWorkersShutdown],
})
export class ObWorkerShutdownModule {}
