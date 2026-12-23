import 'reflect-metadata';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { AuditLogsController } from '@/modules/EE/AuditLogs/AuditLogs.controller';
import { GetAuditLogsQueryDto } from '@/modules/EE/AuditLogs/dtos/GetAuditLogsQuery.dto';
import { getAbilityForRole } from '@/modules/Roles/TenantAbilities';
import { MAX_AUDIT_LOG_DEPTH } from './auditLogAccess';

const admin = getAbilityForRole({ slug: 'admin', permissions: [] } as any);
const viewer = getAbilityForRole({
  slug: 'viewer',
  permissions: [{ subject: 'AuditLog', ability: 'View', value: true }],
} as any);

describe('security events in the audit log', () => {
  const list = jest.fn();
  const options = jest.fn();
  const controller = new AuditLogsController(
    { getAuditLogs: list } as any,
    { getFilterOptions: options } as any,
  );
  const call = (ability: unknown, authorization?: string) => {
    list.mockClear();
    options.mockClear();
    const req = { ability, headers: { authorization } } as any;
    controller.getAuditLogs({}, req);
    controller.getAuditLogFilterOptions(req);
    return [list.mock.calls[0][1], options.mock.calls[0][0]];
  };

  it('are for a signed-in administrator', () => {
    expect(call(admin, 'Bearer abc.def.ghi')).toEqual([true, true]);
  });

  it('are not for a role that may only view the audit log', () => {
    expect(call(viewer, 'Bearer abc.def.ghi')).toEqual([false, false]);
  });

  it('are not for an API key, even of an administrator', () => {
    expect(call(admin, 'Bearer bc_0123456789')).toEqual([false, false]);
    expect(call(admin, 'bc_0123456789')).toEqual([false, false]);
  });

  it('are not for a request without an ability', () => {
    expect(call(undefined)).toEqual([false, false]);
  });
});

describe('audit log page depth', () => {
  const errors = (query: Record<string, unknown>) =>
    validateSync(plainToInstance(GetAuditLogsQueryDto, query)).map(
      (e) => e.property,
    );

  it('allows pages up to the last readable entry', () => {
    expect(errors({})).toEqual([]);
    expect(errors({ page: '1', pageSize: '100' })).toEqual([]);
    expect(errors({ page: String(MAX_AUDIT_LOG_DEPTH / 20) })).toEqual([]);
    expect(
      errors({ page: String(MAX_AUDIT_LOG_DEPTH / 100), pageSize: '100' }),
    ).toEqual([]);
  });

  it('refuses deeper pages, whatever the page size', () => {
    expect(errors({ page: String(MAX_AUDIT_LOG_DEPTH / 20 + 1) })).toEqual([
      'page',
    ]);
    expect(
      errors({ page: String(MAX_AUDIT_LOG_DEPTH / 100 + 1), pageSize: '100' }),
    ).toEqual(['page']);
    expect(errors({ page: '1e300', pageSize: '1' })).toEqual(['page']);
  });
});
