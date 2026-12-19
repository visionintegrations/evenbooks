import { BullModule } from '@nestjs/bullmq';
import { Job, Worker } from 'bullmq';

export interface JobGate {
  pass(job: Job, token?: string): Promise<void>;
}

type Args = ConstructorParameters<typeof Worker>;

/** Runs the job only after the gate let it pass. */
export const behindGate =
  (gate: JobGate, run: (job: Job, token?: string) => Promise<unknown>) =>
  async (job: Job, token?: string) => {
    await gate.pass(job, token);
    return run(job, token);
  };

/**
 * The worker of every `@Processor` in the app, so a new one is covered without
 * doing anything. It keeps the gate of the app it was created in.
 */
export class TenantAwareWorker extends Worker {
  static gate: JobGate | null = null;

  constructor(
    name: Args[0],
    processor?: Args[1],
    opts?: Args[2],
    Connection?: Args[3],
  ) {
    const { gate } = TenantAwareWorker;
    if (!gate) {
      throw new Error(
        `The worker of ${name} has no gate for suspended companies.`,
      );
    }
    if (typeof processor !== 'function') {
      throw new Error(`The worker of ${name} needs a processor function.`);
    }
    super(name, behindGate(gate, processor), opts, Connection);
  }
}

BullModule.workerClass = TenantAwareWorker;
