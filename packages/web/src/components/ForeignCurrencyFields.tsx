/**
 * M8-FX slice 3: the currency box on transaction forms (design/m8-fx-multi-currency.md, "Slice 3 web").
 *
 * `useDocumentFx` decides whether the document is foreign (multi-currency on and the contact's currency is not
 * home), keeps the rate field's text, defaults it from the stored rates for the document date until the user
 * types one, and loads the stored rate in edit mode. `ForeignCurrencyFields` renders nothing for a home document.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { fxQ } from '@/data/fx-queries';
import { ds } from '@/data/source';
import { fxInput, fxRateProblem, homeEquivalent, isForeign, type DocFx } from '@/features/currencies/doc-fx';
import type { FxPaymentPreview, FxPaymentPreviewRequest } from '@/data/types';
import { gainLossText, type RealizedGainLoss } from '@/lib/fx';
import { errorMessage } from '@/lib/api/errors';
import type { Cents } from '@/lib/money';
import { formatMoney } from '@/lib/money';
import { Button } from './ui/button';
import { Input, Label } from './ui/input';

export interface DocumentFx extends DocFx {
  /** The operator configured a rate feed: offer "Get latest rate". */
  feed: boolean;
  setRateText(text: string): void;
  /**
   * A blank new document (Save and new, Clear): forget a typed rate and follow the stored rates again. In edit
   * mode the document's own stored rate comes back instead.
   */
  reset(): void;
  /** Why Save can't go ahead, or null. */
  problem: string | null;
  /** Spread into the save input: `{ exchangeRate }` only for a foreign document. */
  input: { exchangeRate?: string };
}

export function useDocumentFx({
  currency,
  date,
  savedRate,
}: {
  /** The contact's currency (customer or vendor). */
  currency: string | null | undefined;
  /** Document date (YYYY-MM-DD): the default rate is the latest stored on or before it. */
  date: string | null | undefined;
  /** Edit mode: the document's stored rate (text); it wins over the default. */
  savedRate?: string | null;
}): DocumentFx {
  const settings = useQuery(fxQ.settings());
  const fx = settings.data;
  const foreign = isForeign(fx, currency);
  const code = (currency ?? '').toUpperCase();
  // fx-3b: the engine's default for the date (GET /api/ob/fx/rates/resolve); null = none stored.
  const resolved = useQuery({ ...fxQ.resolve(code, date ?? ''), enabled: foreign && Boolean(date) });
  const [rateText, setText] = useState(savedRate ?? '');
  const [touched, setTouched] = useState(Boolean(savedRate));
  const suggested = foreign ? (resolved.data ?? null) : null;

  // The stored rate arrives with the document (edit mode): keep it.
  useEffect(() => {
    if (savedRate) {
      setText(savedRate);
      setTouched(true);
    }
  }, [savedRate]);
  // Another contact (so maybe another currency): default again.
  const lastCode = useRef(code);
  useEffect(() => {
    // '' → code is the contact list loading, not a change of contact.
    if (lastCode.current !== code) {
      if (lastCode.current) setTouched(false);
      lastCode.current = code;
    }
  }, [code]);
  // Until the user types a rate, follow the stored rate for the date.
  useEffect(() => {
    if (!touched && foreign) setText(suggested ?? '');
  }, [touched, foreign, suggested]);

  const value: DocFx = { foreign, currency: code, home: fx?.baseCurrency ?? '', rateText, savedRate };
  return {
    ...value,
    feed: Boolean(fx?.feedConfigured),
    setRateText: (text) => {
      setText(text);
      setTouched(true);
    },
    reset: () => {
      if (savedRate) {
        setText(savedRate);
        setTouched(true);
        return;
      }
      setTouched(false);
      setText(suggested ?? '');
    },
    problem: fxRateProblem(value),
    input: fxInput(value),
  };
}

const money = (cents: Cents, currency: string) => {
  try {
    return formatMoney(cents, { symbol: true, currency });
  } catch {
    return `${formatMoney(cents)} ${currency}`;
  }
};

/** Currency, rate ("1 EUR = [x] USD") and the total in both currencies. Nothing for a home document. */
export function ForeignCurrencyFields({
  fx,
  total,
  id = 'exchange-rate',
  showError = false,
  className = '',
  readOnly = false,
  showHomeTotal = true,
  children,
}: {
  fx: DocumentFx;
  /** fx-3b: false when the form shows its own (fuller) home figure in `children`, e.g. a bank deposit. */
  showHomeTotal?: boolean;
  /** fx-3b: extra lines under the totals (the payment gain/loss hint). */
  children?: ReactNode;
  /** Document total in the foreign currency (cents). */
  total: Cents;
  id?: string;
  /** Show the rate problem (after a Save attempt). */
  showError?: boolean;
  /** Spacing classes for the box (nothing renders at all for a home document). */
  className?: string;
  /** A saved document whose amounts can't change: the rate shows but can't be edited. */
  readOnly?: boolean;
}) {
  const [fetching, setFetching] = useState(false);
  const [feedError, setFeedError] = useState<string | null>(null);
  if (!fx.foreign) return null;
  const home = homeEquivalent(fx, total);

  const getLatest = async () => {
    setFeedError(null);
    setFetching(true);
    try {
      fx.setRateText(await ds().latestFeedRate(fx.currency, fx.home));
    } catch (err) {
      setFeedError(errorMessage(err));
    } finally {
      setFetching(false);
    }
  };

  return (
    <section
      aria-label="Currency"
      data-testid="foreign-currency"
      className={`flex flex-wrap items-end gap-x-6 gap-y-2 rounded-md border border-border bg-surface px-4 py-3 ${className}`}
    >
      <div>
        <p className="text-xs text-muted">Currency</p>
        <p className="font-medium" data-testid="document-currency">
          {fx.currency}
        </p>
      </div>
      <div>
        <Label htmlFor={id}>Exchange rate</Label>
        <div className="flex items-center gap-2">
          <span className="text-sm text-muted">1 {fx.currency} =</span>
          <Input
            id={id}
            inputMode="decimal"
            className="num w-36"
            value={fx.rateText}
            readOnly={readOnly}
            aria-invalid={showError && Boolean(fx.problem)}
            onChange={(e) => fx.setRateText(e.target.value)}
          />
          <span className="text-sm text-muted">{fx.home}</span>
          {fx.feed && !readOnly ? (
            <Button type="button" onClick={() => void getLatest()} disabled={fetching}>
              {fetching ? 'Getting rate…' : 'Get latest rate'}
            </Button>
          ) : null}
        </div>
        {showError && fx.problem ? <p className="mt-1 text-xs text-danger">{fx.problem}</p> : null}
        {feedError ? <p className="mt-1 text-xs text-danger">{feedError}</p> : null}
      </div>
      <div className="ml-auto text-right text-sm">
        <p>
          Total in {fx.currency}{' '}
          <span className="num font-medium" data-testid="foreign-total">
            {money(total, fx.currency)}
          </span>
        </p>
        {showHomeTotal ? (
          <p className="text-muted">
            In {fx.home}{' '}
            <span className="num" data-testid="home-total">
              {home === null ? '—' : money(home, fx.home)}
            </span>
          </p>
        ) : null}
        {children}
      </div>
    </section>
  );
}

/**
 * Pay bills: one rate per foreign currency among the picked bills (each vendor's payment takes its currency's
 * rate). `rateText(code)` is what the field shows (typed, else the stored rate for the date).
 */
export function PaymentRatesFields({
  codes,
  home,
  rateText,
  onChange,
  totals,
  feed,
  problems,
}: {
  codes: readonly string[];
  home: string;
  rateText: (code: string) => string;
  onChange: (code: string, text: string) => void;
  /** Picked amount per currency, in that currency (cents). */
  totals: Readonly<Record<string, Cents>>;
  feed: boolean;
  /** Problem per currency, shown after a Save attempt. */
  problems: Readonly<Record<string, string>>;
}) {
  const [feedError, setFeedError] = useState<string | null>(null);
  if (!codes.length) return null;
  const getLatest = async (code: string) => {
    setFeedError(null);
    try {
      onChange(code, await ds().latestFeedRate(code, home));
    } catch (err) {
      setFeedError(errorMessage(err));
    }
  };
  return (
    <section
      aria-label="Exchange rates"
      data-testid="payment-rates"
      className="mt-4 space-y-3 rounded-md border border-border bg-surface px-4 py-3"
    >
      {codes.map((code) => {
        const text = rateText(code);
        const total = totals[code] ?? 0;
        const home$ = homeEquivalent({ foreign: true, currency: code, home, rateText: text }, total);
        return (
          <div key={code} className="flex flex-wrap items-end gap-x-6 gap-y-2">
            <div>
              <Label htmlFor={`pay-rate-${code}`}>Exchange rate for {code} bills</Label>
              <div className="flex items-center gap-2">
                <span className="text-sm text-muted">1 {code} =</span>
                <Input
                  id={`pay-rate-${code}`}
                  inputMode="decimal"
                  className="num w-36"
                  value={text}
                  aria-invalid={Boolean(problems[code])}
                  onChange={(e) => onChange(code, e.target.value)}
                />
                <span className="text-sm text-muted">{home}</span>
                {feed ? (
                  <Button type="button" onClick={() => void getLatest(code)}>
                    Get latest rate
                  </Button>
                ) : null}
              </div>
              {problems[code] ? <p className="mt-1 text-xs text-danger">{problems[code]}</p> : null}
            </div>
            <p className="ml-auto text-right text-sm">
              Paying <span className="num font-medium">{money(total, code)}</span>
              <span className="text-muted">
                {' '}
                = <span className="num">{home$ === null ? '—' : money(home$, home)}</span>
              </span>
            </p>
          </div>
        );
      })}
      {feedError ? <p className="text-xs text-danger">{feedError}</p> : null}
    </section>
  );
}

/**
 * fx-3b: the realized gain/loss a payment would post, from the engine's preview, 400 ms after the last change.
 * `req` null (home payment, no rate, nothing applied) asks nothing. A failed preview gives null: it never blocks Save.
 */
export function usePaymentFxPreview(
  req: FxPaymentPreviewRequest | null,
  delay = 400,
): { preview: FxPaymentPreview | null; pending: boolean } {
  const key = req ? JSON.stringify(req) : '';
  const [settled, setSettled] = useState<{ key: string; req: FxPaymentPreviewRequest | null }>({
    key: '',
    req: null,
  });
  const reqRef = useRef(req);
  reqRef.current = req;
  useEffect(() => {
    if (!key) {
      setSettled({ key: '', req: null });
      return;
    }
    const t = setTimeout(() => setSettled({ key, req: reqRef.current }), delay);
    return () => clearTimeout(t);
  }, [key, delay]);
  const query = useQuery({
    queryKey: ['fx', 'payment-preview', settled.key],
    queryFn: () => ds().paymentFxPreview(settled.req!),
    enabled: Boolean(settled.key && settled.req),
    retry: false,
    staleTime: 30_000,
  });
  const current = Boolean(key) && settled.key === key;
  return {
    preview: current && query.data ? query.data : null,
    pending: Boolean(key) && (!current || query.isFetching),
  };
}

/** One line: the previewed (or posted) realized gain or loss in home currency. */
export function GainLossHint({
  gainLoss,
  saved = false,
  testId = saved ? 'realized-gain-loss' : 'gain-loss-preview',
}: {
  gainLoss: RealizedGainLoss | null;
  /** A saved payment: what it posted, not what it would post. */
  saved?: boolean;
  testId?: string;
}) {
  return (
    <p className="text-sm" data-testid={testId} aria-live="polite">
      {gainLossText(gainLoss, saved)}
    </p>
  );
}
