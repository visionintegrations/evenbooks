/** Errors after which the server has rolled back the whole transaction. */
const LOST_TRANSACTION_ERRNOS = new Set([
  1053, // ER_SERVER_SHUTDOWN
  1206, // ER_LOCK_TABLE_FULL
  1213, // ER_LOCK_DEADLOCK
  1927, // ER_CONNECTION_KILLED (MariaDB)
]);

/**
 * Detarmines whether the transaction is gone after the given database error, raw
 * or wrapped by Objection: the server rolled all of it back, or the connection is
 * lost. A lock wait timeout (1205) undoes the failed statement only.
 */
export const isTransactionLostError = (error: any): boolean =>
  [error, error?.nativeError].some(
    (e) =>
      !!e &&
      (e.fatal === true ||
        LOST_TRANSACTION_ERRNOS.has(e.errno) ||
        e.code === 'ER_LOCK_DEADLOCK' ||
        // The driver refuses statements on a connection that already failed.
        /^PROTOCOL_/.test(String(e.code ?? ''))),
  );

/**
 * Rethrows the error when the transaction is gone after it. For loops that take
 * any other error as the answer for one document and go on with the next.
 */
export const rethrowLostTransaction = (error: any): void => {
  if (isTransactionLostError(error)) throw error;
};
