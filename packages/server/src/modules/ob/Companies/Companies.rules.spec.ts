import {
  companyCreationRefusal,
  DEFAULT_MAX_COMPANIES_PER_USER,
  isCreateCompanyRoute,
  isWorkspacesRoute,
  maxCompaniesPerUser,
  summarizeOwnedCompanies,
} from './Companies.rules';

describe('maxCompaniesPerUser', () => {
  it('defaults to 25 when unset, empty or invalid', () => {
    expect(DEFAULT_MAX_COMPANIES_PER_USER).toBe(25);
    expect(maxCompaniesPerUser(undefined)).toBe(25);
    expect(maxCompaniesPerUser('')).toBe(25);
    expect(maxCompaniesPerUser('  ')).toBe(25);
    expect(maxCompaniesPerUser('abc')).toBe(25);
    expect(maxCompaniesPerUser('-3')).toBe(25);
    expect(maxCompaniesPerUser('2.5')).toBe(25);
  });

  it('reads a whole number, 0 meaning no limit', () => {
    expect(maxCompaniesPerUser('1')).toBe(1);
    expect(maxCompaniesPerUser(' 40 ')).toBe(40);
    expect(maxCompaniesPerUser('0')).toBe(0);
  });
});

describe('summarizeOwnedCompanies', () => {
  it('counts owned companies, leaving out those being deleted', () => {
    expect(
      summarizeOwnedCompanies([
        { organizationId: 'a', builtAt: '2026-01-01' },
        { organizationId: 'b', builtAt: '2026-01-01', isDeleting: true },
        { organizationId: 'c', builtAt: '2026-01-01', isDeleting: 1 },
        { organizationId: 'd', builtAt: '2026-01-01', isDeleting: 0 },
      ]),
    ).toEqual({ ownedCount: 2, buildingCount: 0 });
  });

  it('treats a started build as building', () => {
    expect(
      summarizeOwnedCompanies([
        { organizationId: 'a', builtAt: null, buildJobId: '17' },
      ]),
    ).toEqual({ ownedCount: 1, buildingCount: 1 });
  });

  it('treats a queued build job as building', () => {
    const rows = [{ organizationId: 'a', builtAt: null, buildJobId: null }];
    expect(summarizeOwnedCompanies(rows, ['a'])).toEqual({
      ownedCount: 1,
      buildingCount: 1,
    });
    // A company whose build failed (unlocked, nothing queued) is not building.
    expect(summarizeOwnedCompanies(rows, [])).toEqual({
      ownedCount: 1,
      buildingCount: 0,
    });
  });

  it('ignores a built company even with a queued job, and deleting ones', () => {
    expect(
      summarizeOwnedCompanies(
        [
          { organizationId: 'a', builtAt: '2026-01-01', buildJobId: null },
          {
            organizationId: 'b',
            builtAt: null,
            buildJobId: '9',
            isDeleting: 1,
          },
        ],
        ['a', 'b'],
      ),
    ).toEqual({ ownedCount: 1, buildingCount: 0 });
  });
});

describe('companyCreationRefusal', () => {
  const verified = { verified: true };

  it('allows a confirmed user under the limit with no build running', () => {
    expect(companyCreationRefusal(verified, 0, 0, 25)).toBeNull();
    expect(companyCreationRefusal({ verified: 1 }, 24, 0, 25)).toBeNull();
  });

  it('refuses an unconfirmed email first', () => {
    expect(companyCreationRefusal({ verified: false }, 0, 0, 25)).toBe(
      'EMAIL_NOT_CONFIRMED',
    );
    expect(companyCreationRefusal({ verified: 0 }, 30, 1, 25)).toBe(
      'EMAIL_NOT_CONFIRMED',
    );
    expect(companyCreationRefusal(null, 0, 0, 25)).toBe('EMAIL_NOT_CONFIRMED');
  });

  it('refuses at and over the limit', () => {
    expect(companyCreationRefusal(verified, 25, 0, 25)).toBe(
      'COMPANY_LIMIT_REACHED',
    );
    expect(companyCreationRefusal(verified, 40, 0, 25)).toBe(
      'COMPANY_LIMIT_REACHED',
    );
    expect(companyCreationRefusal(verified, 1, 0, 1)).toBe(
      'COMPANY_LIMIT_REACHED',
    );
  });

  it('has no limit when the limit is 0', () => {
    expect(companyCreationRefusal(verified, 500, 0, 0)).toBeNull();
  });

  it('refuses while another owned company is still building', () => {
    expect(companyCreationRefusal(verified, 2, 1, 25)).toBe(
      'COMPANY_BUILD_IN_PROGRESS',
    );
    expect(companyCreationRefusal(verified, 2, 1, 0)).toBe(
      'COMPANY_BUILD_IN_PROGRESS',
    );
  });
});

describe('route matching', () => {
  it('matches every route of the workspaces controller', () => {
    expect(isWorkspacesRoute('WorkspacesController')).toBe(true);
    expect(isWorkspacesRoute('OrganizationController')).toBe(false);
    expect(isWorkspacesRoute(undefined)).toBe(false);
  });

  it('matches only POST /workspaces as company creation', () => {
    expect(
      isCreateCompanyRoute('WorkspacesController', 'createWorkspace', 'POST'),
    ).toBe(true);
    expect(
      isCreateCompanyRoute('WorkspacesController', 'createWorkspace', 'post'),
    ).toBe(true);
    expect(
      isCreateCompanyRoute('WorkspacesController', 'listWorkspaces', 'GET'),
    ).toBe(false);
    expect(
      isCreateCompanyRoute('WorkspacesController', 'buildJobStatus', 'GET'),
    ).toBe(false);
    expect(
      isCreateCompanyRoute('OrganizationController', 'build', 'POST'),
    ).toBe(false);
  });
});
