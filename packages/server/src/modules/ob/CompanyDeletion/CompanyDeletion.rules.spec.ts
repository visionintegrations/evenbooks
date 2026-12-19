import { isPaidSubscription, pickNextCompany } from './CompanyDeletion.rules';

const DAY = 24 * 60 * 60 * 1000;
const past = new Date(Date.now() - DAY);
const future = new Date(Date.now() + DAY);
const stripe = { stripeSubscriptionId: 'sub_1' };
const lemon = { lemonSubscriptionId: '1' };

describe('a subscription that stops the deletion of its company', () => {
  it.each([
    ['active', { ...stripe, stripeStatus: 'active' }],
    ['past due', { ...stripe, stripeStatus: 'past_due' }],
    ['unpaid', { ...stripe, stripeStatus: 'unpaid' }],
    [
      'active whatever the dates here say',
      { ...stripe, stripeStatus: 'active', endsAt: past, trialEndsAt: future },
    ],
    ['incomplete', { ...stripe, stripeStatus: 'incomplete' }],
    ['paused', { ...stripe, stripeStatus: 'paused' }],
    ['a trial at the provider', { ...stripe, stripeStatus: 'trialing' }],
    ['a trial with no status', { ...lemon, trialEndsAt: future }],
    ['with no status yet', { ...stripe, endsAt: future }],
    ['with no end', { ...lemon, endsAt: null }],
    [
      'cancelled, in its last period',
      { ...lemon, endsAt: future, canceledAt: past },
    ],
  ])('%s', (_name, subscription) => {
    expect(isPaidSubscription(subscription)).toBe(true);
  });

  it.each([
    ['free', { endsAt: future }],
    ['free without an end', {}],
    ['a local trial', { trialEndsAt: future, endsAt: future }],
    ['cancelled', { ...stripe, stripeStatus: 'canceled', endsAt: future }],
    ['never paid', { ...stripe, stripeStatus: 'incomplete_expired' }],
    [
      'ended, whatever its trial says',
      { ...lemon, endsAt: past, trialEndsAt: future },
    ],
    ['ended', { ...lemon, endsAt: past, canceledAt: past }],
  ])('not one that is %s', (_name, subscription) => {
    expect(isPaidSubscription(subscription)).toBe(false);
  });
});

describe('the next first company of a user', () => {
  const company = (id: number, fields = {}) => ({
    id,
    isInactive: false,
    isDeleting: false,
    ...fields,
  });

  it('is the first one they can work in', () => {
    const companies = [
      company(1, { isDeleting: true }),
      company(2, { isInactive: true }),
      company(3),
      company(4),
      company(5),
    ];
    expect(pickNextCompany(companies, new Set([3]))).toBe(4);
  });

  it('is one they cannot work in now, when there is no other', () => {
    expect(pickNextCompany([company(2)], new Set([2]))).toBe(2);
  });

  it('is none without another company, or when that is being deleted', () => {
    expect(pickNextCompany([], new Set())).toBeNull();
    expect(
      pickNextCompany([company(1, { isDeleting: true })], new Set()),
    ).toBeNull();
  });
});
