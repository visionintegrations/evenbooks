import * as moment from 'moment';

type Subscription = {
  stripeSubscriptionId?: string | null;
  lemonSubscriptionId?: string | null;
  stripeStatus?: string | null;
  endsAt?: Date | string | null;
};

/** Stripe never bills again for these. Any other status can still lead to a bill. */
const ENDED_STATUSES = ['canceled', 'incomplete_expired'];

/**
 * Whether a payment provider still bills for the subscription, or will. One
 * that is cancelled counts until its period ends. So does a trial at the
 * provider, which starts to bill when it ends. A trial that only exists here
 * does not count.
 */
export const isPaidSubscription = (subscription: Subscription): boolean => {
  const { stripeSubscriptionId, lemonSubscriptionId, stripeStatus, endsAt } =
    subscription;
  if (!stripeSubscriptionId && !lemonSubscriptionId) return false;
  if (stripeStatus) return !ENDED_STATUSES.includes(stripeStatus);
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
