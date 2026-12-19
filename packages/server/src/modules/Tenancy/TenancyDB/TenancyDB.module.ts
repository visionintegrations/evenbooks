import * as path from 'path';
import knex from 'knex';
import * as LRUCache from 'lru-cache';
import { Global, Module } from '@nestjs/common';
import { knexSnakeCaseMappers } from 'objection';
import { ClsModule, ClsService } from 'nestjs-cls';
import { ConfigService } from '@nestjs/config';
import { DATE_ONLY_COLUMNS_OPTIONS } from '@/common/constants/database.constants';
import { TENANCY_DB_CONNECTION } from './TenancyDB.constants';
import { UnitOfWork } from './UnitOfWork.service';
import { LostTransactionGuardClient } from '@/modules/ob/LostTransaction/LostTransactionGuardClient';

const lruCache = new LRUCache();

/**
 * Builds the function that returns the current tenant's knex connection.
 * @param {ConfigService} configService
 * @param {ClsService} cls
 */
export const tenancyDatabaseConnectionFactory = async (
  configService: ConfigService,
  cls: ClsService,
) => {
  // Evenbooks: nothing is saved on its own once a transaction is lost. The guard
  // extends the `mysql` client, so another one must not connect without it.
  const client = configService.get('tenantDatabase.client');
  if (client !== 'mysql') {
    throw new Error(`Unsupported tenant database client: ${client}`);
  }
  return () => {
    const organizationId = cls.get('organizationId');
    const database = `${configService.get('tenantDatabase.dbNamePrefix')}${organizationId}`;
    const cachedInstance = lruCache.get(database);

    if (cachedInstance) {
      return cachedInstance;
    }
    const knexInstance = knex({
      client: LostTransactionGuardClient as any,
      connection: {
        host: configService.get('tenantDatabase.host'),
        port: configService.get('tenantDatabase.port'),
        user: configService.get('tenantDatabase.user'),
        password: configService.get('tenantDatabase.password'),
        database,
        charset: 'utf8',
        ...DATE_ONLY_COLUMNS_OPTIONS,
      },
      migrations: {
        directory: configService.get('tenantDatabase.migrationsDir'),
        // Load migrations with this module's own extension: `.js` from dist, `.ts` under ts-jest
        // (the directory resolves to src there). `.js` only left a company built in Jest with no tables.
        loadExtensions: [path.extname(__filename)],
      },
      seeds: {
        directory: configService.get('tenantDatabase.seedsDir'),
      },
      pool: { min: 0, max: 7 },
      ...knexSnakeCaseMappers({ upperCase: true }),
    });
    lruCache.set(database, knexInstance);

    return knexInstance;
  };
};

export const TenancyDatabaseProxyProvider = ClsModule.forFeatureAsync({
  provide: TENANCY_DB_CONNECTION,
  global: true,
  strict: true,
  inject: [ConfigService, ClsService],
  useFactory: tenancyDatabaseConnectionFactory,
  type: 'function',
});

@Global()
@Module({
  imports: [TenancyDatabaseProxyProvider],
  providers: [UnitOfWork],
  exports: [UnitOfWork],
})
export class TenancyDatabaseModule {}
