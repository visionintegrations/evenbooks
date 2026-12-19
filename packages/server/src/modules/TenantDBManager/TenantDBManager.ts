import { Knex } from 'knex';
import { TenantDBAlreadyExists } from './exceptions/TenantDBAlreadyExists';
import { sanitizeDatabaseName } from '@/utils/sanitize-database-name';
import { ConfigService } from '@nestjs/config';
import { SystemKnexConnection } from '../System/SystemDB/SystemDB.constants';
import { Inject, Injectable } from '@nestjs/common';
import { TenantModel } from '../System/models/TenantModel';
import { TenancyContext } from '../Tenancy/TenancyContext.service';
import { TENANCY_DB_CONNECTION } from '../Tenancy/TenancyDB/TenancyDB.constants';

/** Of MySQL and MariaDB: the database does not exist. */
const ER_BAD_DB_ERROR = 1049;

@Injectable()
export class TenantDBManager {
  static knexCache: { [key: string]: Knex } = {};

  constructor(
    private readonly configService: ConfigService,
    private readonly tenancyContext: TenancyContext,

    @Inject(TENANCY_DB_CONNECTION)
    private readonly tenantKnex: () => Knex,

    @Inject(SystemKnexConnection)
    private readonly systemKnex: Knex,
  ) {}

  /**
   * Retrieves the tenant database name.
   * @return {string}
   */
  public getDatabaseName(tenant: Pick<TenantModel, 'organizationId'>) {
    return sanitizeDatabaseName(
      `${this.configService.get('tenantDatabase.dbNamePrefix')}${tenant.organizationId}`,
    );
  }

  /**
   * Determines the tenant database weather exists.
   * @param {TenantModel} of - Evenbooks: another tenant than the current one.
   * @return {Promise<boolean>}
   */
  public async databaseExists(of?: Pick<TenantModel, 'organizationId'>) {
    const tenant = of ?? (await this.tenancyContext.getTenant());
    const databaseName = this.getDatabaseName(tenant);

    const results = await this.systemKnex.raw(
      'SELECT * FROM INFORMATION_SCHEMA.SCHEMATA WHERE SCHEMA_NAME = "' +
        databaseName +
        '"',
    );
    return results[0].length > 0;
  }

  /**
   * Evenbooks: whether the server says that there is no such database. Throws
   * on any other error. `databaseExists` also answers no for a database that
   * our user has lost its rights to.
   */
  public async isDatabaseMissing(
    tenant: Pick<TenantModel, 'organizationId'>,
  ): Promise<boolean> {
    try {
      await this.systemKnex.raw(
        `SHOW CREATE DATABASE ${this.getDatabaseName(tenant)}`,
      );
      return false;
    } catch (error) {
      if ((error as { errno?: number })?.errno === ER_BAD_DB_ERROR) return true;
      throw error;
    }
  }

  /**
   * Creates a tenant database.
   * @throws {TenantAlreadyInitialized}
   * @return {Promise<void>}
   */
  public async createDatabase(): Promise<void> {
    const tenant = await this.tenancyContext.getTenant();
    const databaseName = this.getDatabaseName(tenant);

    await this.throwErrorIfTenantDBExists(tenant);

    await this.systemKnex.raw(
      `CREATE DATABASE ${databaseName} DEFAULT CHARACTER SET utf8 DEFAULT COLLATE utf8_general_ci`,
    );
  }

  /**
   * Dropdowns the tenant database if it was exist.
   * @param {ITenant} tenant -
   */
  public async dropDatabaseIfExists() {
    const _tenant = await this.tenancyContext.getTenant();
    const isExists = await this.databaseExists();

    if (!isExists) {
      return;
    }
    await this.dropDatabase();
  }

  /**
   * dropdowns the tenant's database.
   */
  public async dropDatabase() {
    const tenant = await this.tenancyContext.getTenant();
    const databaseName = this.getDatabaseName(tenant);

    await this.systemKnex.raw(`DROP DATABASE IF EXISTS ${databaseName}`);
  }

  /**
   * Evenbooks: drops the database of a tenant whose row is gone already, so it
   * can't be looked up any more.
   */
  public async dropDatabaseOf(tenant: Pick<TenantModel, 'organizationId'>) {
    await this.systemKnex.raw(
      `DROP DATABASE IF EXISTS ${this.getDatabaseName(tenant)}`,
    );
  }

  /**
   * Migrate tenant database schema to the latest version.
   * @return {Promise<void>}
   */
  public async migrate(): Promise<void> {
    await this.tenantKnex().migrate.latest();
  }

  /**
   * Throws error if the tenant database already exists.
   * @return {Promise<void>}
   */
  async throwErrorIfTenantDBExists(_tenant: TenantModel) {
    const isExists = await this.databaseExists();
    if (isExists) {
      throw new TenantDBAlreadyExists();
    }
  }
}
