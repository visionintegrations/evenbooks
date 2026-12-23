import { CompanyUserWritesService } from './CompanyUserWrites.service';

const COMPANY = { id: 7, organizationId: 'org-7' } as any;
const LOGIN = { id: 5, email: 'ann@example.com' } as any;
const deadlock = () =>
  Object.assign(new Error('Deadlock found'), { code: 'ER_LOCK_DEADLOCK' });

/** A model that answers its queries one after another, and keeps the calls. */
const model = (...answers: unknown[]) => {
  const queries: unknown[][][] = [];
  const query = () => {
    const calls: unknown[][] = [];
    queries.push(calls);
    const answer = answers[queries.length - 1];
    const builder: any = new Proxy(
      {},
      {
        get: (_target, name) => {
          if (name === 'then') {
            return (ok: any, fail: any) =>
              (answer instanceof Error
                ? Promise.reject(answer)
                : Promise.resolve(answer)
              ).then(ok, fail);
          }
          return (...args: unknown[]) => {
            calls.push([name, ...args]);
            return builder;
          };
        },
      },
    );
    return builder;
  };
  return { queries, proxy: () => ({ query }) };
};

const setup = (models: {
  users?: ReturnType<typeof model>;
  roles?: ReturnType<typeof model>;
  creditNotes?: ReturnType<typeof model>;
  vendorCredits?: ReturnType<typeof model>;
  runIn?: () => Promise<never>;
}) => {
  const runIn = jest.fn(
    models.runIn ?? ((_company: any, work: () => Promise<unknown>) => work()),
  );
  const proxyOf = (it = model()) => it.proxy as any;
  const service = new CompanyUserWritesService(
    { runIn } as any,
    proxyOf(models.users),
    proxyOf(models.roles),
    proxyOf(models.creditNotes),
    proxyOf(models.vendorCredits),
  );
  const logger = { error: jest.fn() };
  (service as any).logger = logger;
  return { service, runIn, logger };
};

describe('CompanyUserWritesService', () => {
  it('tells whether the user was still as expected', async () => {
    const users = model(1, 0);
    const { service, runIn } = setup({ users });
    const expected = { id: 50, active: true };
    expect(await service.patch(COMPANY, expected, { active: false })).toBe(
      true,
    );
    expect(await service.patch(COMPANY, expected, { active: false })).toBe(
      false,
    );
    expect(users.queries[0]).toEqual([
      ['where', expected],
      ['patch', { active: false }],
    ]);
    expect(runIn).toHaveBeenCalledWith(COMPANY, expect.any(Function));
  });

  it('repeats one statement that a deadlock ended', async () => {
    const users = model(deadlock(), { id: '60' });
    const { service } = setup({ users });
    expect(await service.insert(COMPANY, { email: LOGIN.email })).toBe(60);
    expect(users.queries).toHaveLength(2);
  });

  it('gives up on deadlocks as on a database that is down', async () => {
    const users = model(deadlock(), deadlock(), deadlock(), deadlock());
    const { service } = setup({ users });
    await expect(service.delete(COMPANY, { id: 50 })).rejects.toMatchObject({
      code: 'COMPANY_NOT_READABLE',
    });
    expect(users.queries).toHaveLength(4);
  });

  it('keeps the cause of a failure in the log, not in the answer', async () => {
    const { service, logger } = setup({
      runIn: () => Promise.reject(new Error('connect 10.0.0.1')),
    });
    const error = await service.findMember(COMPANY, LOGIN).catch((e) => e);
    expect(error.code).toBe('COMPANY_NOT_READABLE');
    expect(error.getStatus()).toBe(503);
    expect(JSON.stringify(error.getResponse())).not.toContain('10.0.0.1');
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('10.0.0.1'),
    );
  });

  it('finds a member by the link, and by email only without one', async () => {
    const linked = model({ id: 50 });
    expect(
      await setup({ users: linked }).service.findMember(COMPANY, LOGIN),
    ).toEqual({ id: 50 });
    expect(linked.queries).toHaveLength(1);
    expect(linked.queries[0]).toContainEqual(['findOne', { systemUserId: 5 }]);

    const byEmail = model(undefined, { id: 51 });
    expect(
      await setup({ users: byEmail }).service.findMember(COMPANY, LOGIN),
    ).toEqual({ id: 51 });
    expect(byEmail.queries[1]).toEqual(
      expect.arrayContaining([
        ['whereNotNull', 'inviteAcceptedAt'],
        ['whereNull', 'systemUserId'],
        ['findOne', { email: LOGIN.email }],
      ]),
    );
  });

  it('takes only an invitation nobody accepted', async () => {
    const users = model({ id: 52 });
    const { service } = setup({ users });
    expect(await service.findInvited(COMPANY, [LOGIN.email])).toEqual({
      id: 52,
    });
    expect(users.queries[0]).toEqual(
      expect.arrayContaining([
        ['whereNull', 'inviteAcceptedAt'],
        ['whereIn', 'email', [LOGIN.email]],
      ]),
    );
  });

  it('refuses a role that the company does not have', async () => {
    const roles = model(undefined);
    const { service, logger } = setup({ roles });
    const refused = { code: 'ROLE_NOT_FOUND' };
    await expect(service.getRole(COMPANY, 9)).rejects.toMatchObject(refused);
    // Nothing is looked up for what is no id.
    for (const id of ['1 or 1', [1], undefined]) {
      await expect(service.getRole(COMPANY, id)).rejects.toMatchObject(refused);
    }
    expect(roles.queries).toHaveLength(1);
    expect(logger.error).not.toHaveBeenCalled();
  });

  it.each([
    [0, 0, false],
    [1, 0, true],
    [0, 1, true],
  ])(
    'with %i credit notes and %i vendor credits, has credits: %p',
    async (notes, credits, expected) => {
      const { service } = setup({
        creditNotes: model(notes),
        vendorCredits: model(credits),
      });
      expect(await service.hasCredits(COMPANY, 50)).toBe(expected);
    },
  );
});
