import { isTransactionLostError } from './lostTransaction';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const MySqlClient = require('knex/lib/dialects/mysql');

interface ConnectionState {
  /** Settles once the last statement of the connection is done. */
  tail: Promise<unknown>;
  /** The error that ended the transaction of the connection. */
  lost: { error: any; message: string } | null;
}

const states = new WeakMap<object, ConnectionState>();

const isFinalRollback = (sql: string) => /^ROLLBACK;?$/i.test(sql);
const isFinalCommit = (sql: string) => /^COMMIT;?$/i.test(sql);

/** A new error each time, since Knex adds the statement to the message. */
const lostTransactionError = ({ error, message }: ConnectionState['lost']) =>
  Object.assign(
    new Error(`The database rolled the transaction back: ${message}`),
    {
      code: error.code,
      errno: error.errno,
      sqlState: error.sqlState,
      fatal: error.fatal,
      cause: error,
    },
  );

/**
 * The MySQL client of Knex, for work that shares one transaction between several
 * listeners. After a deadlock the server has rolled the transaction back, and the
 * next statements on the connection would save on their own, one by one. So the
 * statements are sent one at a time, and once the transaction is lost the ones
 * that still follow in it fail, its COMMIT included.
 */
export class LostTransactionGuardClient extends MySqlClient {
  _query(connection: object, query: any): Promise<any> {
    let state = states.get(connection);
    if (!state) {
      state = { tail: Promise.resolve(), lost: null };
      states.set(connection, state);
    }
    const result = state.tail.then(() =>
      this.guarded(state, connection, query),
    );
    state.tail = result.catch(() => {});
    return result;
  }

  private async guarded(
    state: ConnectionState,
    connection: object,
    query: any,
  ) {
    const send = () => super._query(connection, query);
    if (!this.transacting) return send();

    const sql = String((typeof query === 'string' ? query : query?.sql) ?? '');
    const { lost } = state;
    if (isFinalRollback(sql) || isFinalCommit(sql)) {
      // The connection goes back to the pool after this one.
      state.lost = null;
    }
    if (lost && !isFinalRollback(sql)) throw lostTransactionError(lost);
    try {
      return await send();
    } catch (error) {
      if (!isFinalCommit(sql) && isTransactionLostError(error)) {
        state.lost = { error, message: error.message };
      }
      throw error;
    }
  }
}
