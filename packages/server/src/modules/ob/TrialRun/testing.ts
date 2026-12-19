import { knex, Knex } from 'knex';

// The real MySQL dialect, so the transactions behave as in production.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MySqlClient = require('knex/lib/dialects/mysql2');

/**
 * A knex that runs its statements nowhere, and records them in `statements`.
 * A statement that is in `failures` fails with that error.
 */
export const createOfflineKnex = (): {
  db: Knex;
  statements: string[];
  failures: Map<string, Error>;
} => {
  const statements: string[] = [];
  const failures = new Map<string, Error>();

  class OfflineClient extends MySqlClient {
    _driver() {
      return {};
    }
    async acquireRawConnection() {
      return { stream: { destroyed: false } };
    }
    async destroyRawConnection() {}
    async _query(_connection: unknown, query: any) {
      const sql = typeof query === 'string' ? query : query.sql;
      statements.push(sql);
      if (failures.has(sql)) throw failures.get(sql);
      if (typeof query === 'string') return;
      query.response = [[], []];
      return query;
    }
  }
  const db = knex({ client: OfflineClient as any, connection: {} });
  return { db, statements, failures };
};

/** Lets the pending after-commit callbacks run. */
export const hooksSettled = () =>
  new Promise((resolve) => setTimeout(resolve, 20));
