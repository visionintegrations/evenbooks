const ATTEMPTS = 4;

export const isDeadlock = (error: any): boolean =>
  [error?.code, error?.nativeError?.code].includes('ER_LOCK_DEADLOCK');

/**
 * Runs the work again when the database ended it to resolve a deadlock. Only for
 * work that is one whole transaction or statement: nothing of it was saved then.
 */
export async function retryOnDeadlock<T>(work: () => Promise<T>): Promise<T> {
  for (let attempt = 1; ; attempt++) {
    try {
      return await work();
    } catch (error) {
      if (!isDeadlock(error) || attempt >= ATTEMPTS) throw error;
      await new Promise((resolve) =>
        setTimeout(resolve, 20 * attempt + Math.random() * 30),
      );
    }
  }
}
