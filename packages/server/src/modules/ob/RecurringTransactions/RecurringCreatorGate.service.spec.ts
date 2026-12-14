import {
  CREATOR_NOT_AUTHORISED,
  RecurringCreatorGate,
} from './RecurringCreatorGate.service';

const role = (slug: string, ...perms: [string, string][]) => ({
  slug,
  permissions: perms.map(([ability, subject]) => ({
    ability,
    subject,
    value: true,
  })),
});

function gateWith(user: any) {
  const findOne = jest.fn(() => ({
    withGraphFetched: jest.fn(async () => user),
  }));
  const model = () => ({ query: () => ({ findOne }) });
  return { gate: new RecurringCreatorGate(model as any), findOne };
}

const accepted = new Date('2026-12-01');
const bill = { id: 1, txnType: 'bill', createdBy: 7 } as any;

describe('B4 RecurringCreatorGate', () => {
  it('allows a creator who is active and can still Create the type', async () => {
    const { gate, findOne } = gateWith({
      active: true,
      inviteAcceptedAt: accepted,
      role: role('staff', ['Create', 'Bill']),
    });
    await expect(gate.denyReason(bill)).resolves.toBeNull();
    expect(findOne).toHaveBeenCalledWith('systemUserId', 7);
  });

  it('allows the admin role', async () => {
    const { gate } = gateWith({
      active: true,
      inviteAcceptedAt: accepted,
      role: role('admin'),
    });
    await expect(gate.denyReason(bill)).resolves.toBeNull();
  });

  it.each([
    ['removed from the organization', null],
    [
      'inactivated',
      {
        active: false,
        inviteAcceptedAt: accepted,
        role: role('admin'),
      },
    ],
    [
      'never accepted the invite',
      { active: true, inviteAcceptedAt: null, role: role('admin') },
    ],
    [
      'demoted to a role without Create on the type',
      {
        active: true,
        inviteAcceptedAt: accepted,
        role: role('staff', ['View', 'Bill'], ['Create', 'SaleInvoice']),
      },
    ],
  ])('denies a creator who was %s', async (_label, user) => {
    const { gate } = gateWith(user);
    const reason = await gate.denyReason(bill);
    expect(reason).toMatch(new RegExp(`^${CREATOR_NOT_AUTHORISED}: `));
    expect(reason).toContain('Resume it as an authorised user');
  });

  it('denies a template with no recorded creator', async () => {
    const { gate, findOne } = gateWith(null);
    await expect(
      gate.denyReason({ ...bill, createdBy: null }),
    ).resolves.toMatch(/no recorded creator/);
    expect(findOne).not.toHaveBeenCalled();
  });
});
