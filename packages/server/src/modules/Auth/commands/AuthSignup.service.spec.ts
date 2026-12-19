import { AuthSignupService } from './AuthSignup.service';
import { CompanyCreationService } from '@/modules/ob/CompanyCreation/CompanyCreation.service';
import { ERRORS } from '../Auth.constants';

describe('AuthSignupService', () => {
  const build = (restrictions: Record<string, unknown>) => {
    const configService = {
      get: jest.fn((key: string) =>
        key === 'signupRestrictions'
          ? restrictions
          : key === 'signupConfirmation'
            ? { enabled: false }
            : undefined,
      ),
    };
    const insert = jest.fn().mockImplementation(async (row) => ({
      id: 7,
      ...row,
    }));
    const systemUserModel = {
      query: jest.fn().mockReturnValue({
        insert,
        findOne: jest.fn().mockResolvedValue(null),
      }),
    };
    const tenantsManager = {
      createTenant: jest
        .fn()
        .mockResolvedValue({ id: 99, organizationId: 'org-new' }),
    };
    const service = new AuthSignupService(
      configService as any,
      { emitAsync: jest.fn().mockResolvedValue([]) } as any,
      tenantsManager as any,
      { set: jest.fn() } as any,
      systemUserModel as any,
      // No stored setting: the server settings decide.
      new CompanyCreationService(
        configService as any,
        { query: () => ({ findOne: async () => undefined }) } as any,
      ),
    );
    return { service, insert, tenantsManager };
  };
  const dto = {
    firstName: 'Robin',
    lastName: 'Ash',
    email: 'robin.ash@example.test',
    password: 'long-enough-pw-1',
  };

  describe('validateSignupRestrictions', () => {
    it('does nothing while sign-up is open', async () => {
      const { service } = build({ disabled: false });
      await expect(
        service.validateSignupRestrictions(dto.email),
      ).resolves.toBeUndefined();
    });

    it('refuses everyone when sign-up is disabled with no exceptions', async () => {
      // The env-driven config yields empty lists, which take the allow-list branch and refuse everyone.
      const { service } = build({
        disabled: true,
        allowedEmails: [],
        allowedDomains: [],
      });
      await expect(
        service.validateSignupRestrictions(dto.email),
      ).rejects.toMatchObject({
        errorType: ERRORS.SIGNUP_RESTRICTED_NOT_ALLOWED,
      });
      const bare = build({ disabled: true });
      await expect(
        bare.service.validateSignupRestrictions(dto.email),
      ).rejects.toMatchObject({ errorType: ERRORS.SIGNUP_RESTRICTED });
    });

    it('lets only allowed emails and domains through when disabled', async () => {
      const { service } = build({
        disabled: true,
        allowedEmails: ['ok@example.test'],
        allowedDomains: ['firm.test'],
      });
      await expect(
        service.validateSignupRestrictions('ok@example.test'),
      ).resolves.toBeUndefined();
      await expect(
        service.validateSignupRestrictions('x@firm.test'),
      ).resolves.toBeUndefined();
      await expect(
        service.validateSignupRestrictions(dto.email),
      ).rejects.toMatchObject({
        errorType: ERRORS.SIGNUP_RESTRICTED_NOT_ALLOWED,
      });
    });
  });

  describe('signUp', () => {
    it('does not create a user when sign-up is disabled', async () => {
      const { service, insert, tenantsManager } = build({
        disabled: true,
        allowedEmails: [],
        allowedDomains: [],
      });
      await expect(service.signUp(dto as any)).rejects.toMatchObject({
        errorType: ERRORS.SIGNUP_RESTRICTED_NOT_ALLOWED,
      });
      expect(tenantsManager.createTenant).not.toHaveBeenCalled();
      expect(insert).not.toHaveBeenCalled();
    });

    it('always creates a new company for the user, never joins an existing one', async () => {
      const { service, insert, tenantsManager } = build({ disabled: false });
      // A caller-supplied tenant id must not win over the new company's.
      await service.signUp({ ...dto, tenantId: 1 } as any);
      expect(tenantsManager.createTenant).toHaveBeenCalledTimes(1);
      expect(insert).toHaveBeenCalledWith(
        expect.objectContaining({ tenantId: 99 }),
      );
    });
  });
});
