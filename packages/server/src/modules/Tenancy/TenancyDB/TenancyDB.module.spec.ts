import { LostTransactionGuardClient } from '@/modules/ob/LostTransaction/LostTransactionGuardClient';
import { tenancyDatabaseConnectionFactory } from './TenancyDB.module';

describe('tenancyDatabaseConnectionFactory', () => {
  const createConnection = async (
    dbNamePrefix: string,
    organizationId: string,
  ) => {
    const config: Record<string, unknown> = {
      'tenantDatabase.client': 'mysql',
      'tenantDatabase.host': 'localhost',
      'tenantDatabase.port': 3306,
      'tenantDatabase.user': 'user',
      'tenantDatabase.password': 'password',
      'tenantDatabase.dbNamePrefix': dbNamePrefix,
    };
    const configService = { get: (key: string) => config[key] } as any;
    const cls = { get: () => organizationId } as any;

    const getConnection = await tenancyDatabaseConnectionFactory(
      configService,
      cls,
    );
    return getConnection();
  };

  it('connects to the tenant database named with the configured prefix', async () => {
    const connection = await createConnection(
      'bigcapital_integration_tenant_',
      'org-custom-prefix',
    );

    expect(connection.client.config.connection.database).toBe(
      'bigcapital_integration_tenant_org-custom-prefix',
    );
    await connection.destroy();
  });

  it('still uses the default prefix when that is the configured one', async () => {
    const connection = await createConnection(
      'bigcapital_tenant_',
      'org-default-prefix',
    );

    expect(connection.client.config.connection.database).toBe(
      'bigcapital_tenant_org-default-prefix',
    );
    await connection.destroy();
  });

  it('guards the tenant connection against lost transactions', async () => {
    const connection = await createConnection(
      'bigcapital_tenant_',
      'org-guard',
    );

    expect(connection.client).toBeInstanceOf(LostTransactionGuardClient);
    await connection.destroy();
  });

  it.each(['mysql2', 'pg', undefined])(
    'refuses the client %s, which the guard does not cover',
    async (client) => {
      const config = { get: () => client } as any;
      const cls = { get: () => 'org-other-client' } as any;

      await expect(
        tenancyDatabaseConnectionFactory(config, cls),
      ).rejects.toThrow(/Unsupported tenant database client/);
    },
  );
});
