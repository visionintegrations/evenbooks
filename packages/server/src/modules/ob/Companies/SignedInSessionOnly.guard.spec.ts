import { SignedInSessionOnlyGuard } from './SignedInSessionOnly.guard';

class WorkspacesController {}
class AccountsController {}

function ctx(controller: any, authorization?: string, type = 'http'): any {
  return {
    getType: () => type,
    getClass: () => controller,
    switchToHttp: () => ({
      getRequest: () => ({
        headers: authorization === undefined ? {} : { authorization },
      }),
    }),
  };
}

describe('SignedInSessionOnlyGuard', () => {
  const guard = new SignedInSessionOnlyGuard();
  const apiKey = 'Bearer bc_0123456789abcdef';

  it('refuses an API key on the workspace routes', () => {
    expect(() => guard.canActivate(ctx(WorkspacesController, apiKey))).toThrow(
      expect.objectContaining({
        errorType: 'SIGNED_IN_SESSION_REQUIRED',
        httpStatus: 403,
      }),
    );
  });

  it('accepts a signed-in session on the workspace routes', () => {
    expect(
      guard.canActivate(ctx(WorkspacesController, 'Bearer eyJhbGciOi.jwt.x')),
    ).toBe(true);
    // Without credentials the authentication guard answers, not this one.
    expect(guard.canActivate(ctx(WorkspacesController))).toBe(true);
  });

  it('leaves other routes to their own rules', () => {
    expect(guard.canActivate(ctx(AccountsController, apiKey))).toBe(true);
    expect(guard.canActivate(ctx(WorkspacesController, apiKey, 'rpc'))).toBe(
      true,
    );
  });
});
