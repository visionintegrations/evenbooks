import { formatMoney } from '@/lib/money';
import type { PaymentTotals } from './payment-allocation';

/** Receive payment footer totals (spec 3.4): Amount to apply and Amount to credit (plus credits used, P4d). */
export function PaymentTotalsPanel({ totals }: { totals: PaymentTotals }) {
  return (
    <dl className="rounded-md border border-border bg-surface px-4 py-3 text-sm">
      {totals.creditsUsed ? (
        <div className="flex justify-between py-1.5">
          <dt className="text-muted">Credits used</dt>
          <dd className="num text-muted">{formatMoney(totals.creditsUsed, { symbol: true })}</dd>
        </div>
      ) : null}
      <div className="flex justify-between py-1.5">
        <dt>Amount to apply</dt>
        <dd className="num">{formatMoney(totals.amountToApply, { symbol: true })}</dd>
      </div>
      <div className="flex justify-between py-1.5">
        <dt>Amount to credit</dt>
        <dd className={totals.amountToCredit < 0 ? 'num text-danger' : 'num'}>
          {formatMoney(totals.amountToCredit, { symbol: true })}
        </dd>
      </div>
    </dl>
  );
}
