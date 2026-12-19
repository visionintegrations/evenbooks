/**
 * Enumeration that represents transaction isolation levels for use with the {@link Transactional} annotation
 */
export enum IsolationLevel {
  /**
   * A constant indicating that dirty reads, non-repeatable reads and phantom reads can occur.
   */
  READ_UNCOMMITTED = 'read uncommitted',
  /**
   * A constant indicating that dirty reads are prevented; non-repeatable reads and phantom reads can occur.
   */
  READ_COMMITTED = 'read committed',
  /**
   * A constant indicating that dirty reads and non-repeatable reads are prevented; phantom reads can occur.
   */
  REPEATABLE_READ = 'repeatable read',
  /**
   * A constant indicating that dirty reads, non-repeatable reads and phantom reads are prevented.
   */
  SERIALIZABLE = 'serializable',
}

/**
 * @param {any} maybeTrx
 * @returns {maybeTrx is import('objection').TransactionOrKnex & { executionPromise: Promise<any> }}
 */
function checkIsTransaction(maybeTrx) {
  return Boolean(maybeTrx && maybeTrx.executionPromise);
}

/**
 * Wait for a transaction to be complete. A savepoint is complete once all of
 * its parent transactions are: releasing it commits nothing.
 * @param {import('objection').TransactionOrKnex} [trx]
 */
export async function waitForTransaction(trx) {
  for (
    let current = trx;
    checkIsTransaction(current);
    current = current.parentTransaction
  ) {
    await current.executionPromise;
  }
}

/**
 * Run a callback when the transaction is done.
 * @param {import('objection').TransactionOrKnex | undefined} trx
 * @param {Function} callback
 */
export function runAfterTransaction(trx, callback) {
  waitForTransaction(trx).then(
    () => {
      // If transaction success, then run action
      return Promise.resolve(callback()).catch((error) => {
        setTimeout(() => {
          throw error;
        });
      });
    },
    () => {
      // Ignore transaction error
    },
  );
}

/**
 * Commit a transaction, and reject when the commit fails. Knex resolves
 * `commit()` either way: only `executionPromise` tells a failed commit, e.g.
 * because the connection is lost.
 * @param {import('knex').Knex.Transaction} trx
 * @returns {Promise<void>}
 */
export async function commitTransaction(trx) {
  await trx.commit();
  await trx.executionPromise;
}

/**
 * Roll back a transaction whose work was only a trial run. Rolling back with an
 * error makes the transaction reject; without one it counts as complete and the
 * `runAfterTransaction` callbacks of the discarded work would run.
 * @param {import('knex').Knex.Transaction} trx
 * @returns {Promise<void>}
 */
export async function rollbackTrialRun(trx) {
  await trx.rollback(new Error('The trial run is rolled back.'));
}
