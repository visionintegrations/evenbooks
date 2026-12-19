import { knex, Knex } from 'knex';

// The real MySQL dialect, so the transactions behave as in production.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const MySqlClient = require('knex/lib/dialects/mysql2');

/** A knex that runs its statements nowhere, and records them in `statements`. */
export const createOfflineKnex = (): { db: Knex; statements: string[] } => {
  const statements: string[] = [];

  class OfflineClient extends MySqlClient {
    _driver() {
      return {};
    }
    async acquireRawConnection() {
      return { stream: { destroyed: false } };
    }
    async destroyRawConnection() {}
    async _query(_connection: unknown, query: any) {
      statements.push(query.sql);
      query.response = [[], []];
      return query;
    }
  }
  const db = knex({ client: OfflineClient as any, connection: {} });
  return { db, statements };
};

/** Lets the pending after-commit callbacks run. */
export const hooksSettled = () =>
  new Promise((resolve) => setTimeout(resolve, 20));
