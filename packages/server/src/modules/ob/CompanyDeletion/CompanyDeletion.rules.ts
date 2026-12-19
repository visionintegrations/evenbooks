import * as moment from 'moment';

type Subscription = {
  stripeSubscriptionId?: string | null;
  lemonSubscriptionId?: string | null;
  stripeStatus?: string | null;
  trialEndsAt?: Date | string | null;
  endsAt?: Date | string | null;
};

/** Stripe collects, or tries to collect, for these. */
const PAID_STATUSES = ['active', 'past_due', 'unpaid'];

/**
 * Whether a payment provider still bills for the subscription. One that is
 * cancelled counts until its period ends. A trial does not.
 */
export const isPaidSubscription = (subscription: Subscription): boolean => {
  const { stripeSubscriptionId, lemonSubscriptionId, stripeStatus } =
    subscription;
  if (!stripeSubscriptionId && !lemonSubscriptionId) return false;
  if (stripeStatus) return PAID_STATUSES.includes(stripeStatus);

  const { trialEndsAt, endsAt } = subscription;
  if (trialEndsAt && moment().isBefore(trialEndsAt)) return false;
  return !endsAt || moment().isBefore(endsAt);
};

interface Company {
  id: number;
  isInactive: boolean;
  isDeleting: boolean;
}

/**
 * The company that becomes a user's first one, of those they are a member of,
 * or null. Not one that is being deleted too. One they can work in goes first.
 */
export const pickNextCompany = (
  companies: Company[],
  suspended: Set<number>,
): number | null => {
  const left = companies.filter((company) => company && !company.isDeleting);
  const usable = left.find(
    ({ id, isInactive }) => !isInactive && !suspended.has(Number(id)),
  );
  return (usable ?? left[0])?.id ?? null;
};
