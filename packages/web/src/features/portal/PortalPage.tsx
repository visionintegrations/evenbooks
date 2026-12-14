/**
 * The customer portal (`/portal/$token`): one customer's open and paid invoices, estimates and statements, opened
 * from a link the business shares. Public, no session, no app shell; every call is scoped to the link's customer
 * by the engine. Invoices and estimates open inside the portal (`/portal/$token/invoices/$invoiceId`,
 * `/portal/$token/estimates/$estimateId`).
 */
import { useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { Input, Label } from '@/components/ui/input';
import { Badge } from '@/components/ui/misc';
import { Loading } from '@/components/ui/query-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { publicRequest } from '@/data/engine/http';
import { formatDate, todayIso } from '@/lib/dates';
import {
  defaultStatementRange,
  portalView,
  statementRangeError,
  type PortalSummary,
  type PortalView,
} from './portal-model';
import { LinkProblem, OrgHeader, PublicFrame } from './public-layout';
import { PublicInvoiceView } from './PublicInvoiceView';
import { useViewBeacon } from './use-view-beacon';
import { PublicEstimateView } from '@/features/public-estimate/PublicEstimatePage';

export const portalBase = (token: string) => `/api/ob/public/portal/${encodeURIComponent(token)}`;

const usePortal = (token: string) =>
  useQuery({
    queryKey: ['public-portal', token],
    queryFn: () => publicRequest<PortalSummary>('GET', portalBase(token)),
    retry: false,
  });

const d = (iso: string) => (iso ? formatDate(iso.slice(0, 10)) : '');

export function PortalPage() {
  const { token } = useParams({ strict: false }) as { token: string };
  const portal = usePortal(token);
  return (
    <PublicFrame wide>
      {portal.isPending ? (
        <Loading label="Loading your account…" />
      ) : portal.isError ? (
        <LinkProblem error={portal.error} what="Account" />
      ) : (
        <PortalBody token={token} view={portalView(portal.data)} logoUri={portal.data.organization.logoUri} />
      )}
    </PublicFrame>
  );
}

function PortalBody({ token, view, logoUri }: { token: string; view: PortalView; logoUri: string | null }) {
  return (
    <>
      <OrgHeader name={view.orgName} address={view.orgAddress} logoUri={logoUri} />
      <div className="mt-5 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm text-muted">Account for</p>
          <h1 className="text-2xl font-semibold">{view.customerName}</h1>
        </div>
        <dl className="flex gap-8 text-right">
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Open balance</dt>
            <dd className="num text-2xl font-semibold">{view.openBalance}</dd>
          </div>
          <div>
            <dt className="text-xs font-semibold uppercase tracking-wide text-muted">Overdue</dt>
            <dd className={`num text-2xl font-semibold ${view.hasOverdue ? 'text-danger' : ''}`}>
              {view.overdueBalance}
            </dd>
          </div>
        </dl>
      </div>

      <Tabs defaultValue="open" className="mt-6">
        <TabsList>
          <TabsTrigger value="open">Open invoices ({view.open.length})</TabsTrigger>
          <TabsTrigger value="paid">Paid</TabsTrigger>
          <TabsTrigger value="estimates">Estimates</TabsTrigger>
          <TabsTrigger value="statements">Statements</TabsTrigger>
        </TabsList>

        <TabsContent value="open" className="mt-3">
          {view.open.length ? (
            <table className="w-full text-sm" aria-label="Open invoices">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
                  <th className="py-1.5">Invoice</th>
                  <th className="py-1.5">Date</th>
                  <th className="py-1.5">Due</th>
                  <th className="py-1.5 text-right">Total</th>
                  <th className="py-1.5 text-right">Balance due</th>
                  <th className="py-1.5" />
                </tr>
              </thead>
              <tbody>
                {view.open.map((i) => (
                  <tr key={i.id} className="border-b border-border">
                    <td className="py-1.5">
                      <Link
                        to="/portal/$token/invoices/$invoiceId"
                        params={{ token, invoiceId: String(i.id) }}
                        className="font-medium text-primary hover:underline"
                      >
                        {i.invoiceNo}
                      </Link>
                    </td>
                    <td className="num py-1.5">{d(i.invoiceDate)}</td>
                    <td className="num py-1.5">
                      {d(i.dueDate)} {i.overdue ? <Badge tone="danger">Overdue</Badge> : null}
                    </td>
                    <td className="num py-1.5 text-right">{i.totalText}</td>
                    <td className="num py-1.5 text-right font-medium">{i.balanceText}</td>
                    <td className="py-1.5 text-right">
                      <Link
                        to="/portal/$token/invoices/$invoiceId"
                        params={{ token, invoiceId: String(i.id) }}
                        className="text-sm font-medium text-primary hover:underline"
                        aria-label={`View and pay invoice ${i.invoiceNo}`}
                      >
                        View and pay
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="py-6 text-sm text-muted">Nothing is due right now.</p>
          )}
        </TabsContent>

        <TabsContent value="paid" className="mt-3">
          {view.paid.length ? (
            <table className="w-full text-sm" aria-label="Paid invoices">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
                  <th className="py-1.5">Invoice</th>
                  <th className="py-1.5">Date</th>
                  <th className="py-1.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {view.paid.map((i) => (
                  <tr key={i.id} className="border-b border-border">
                    <td className="py-1.5">
                      <Link
                        to="/portal/$token/invoices/$invoiceId"
                        params={{ token, invoiceId: String(i.id) }}
                        className="font-medium text-primary hover:underline"
                      >
                        {i.invoiceNo}
                      </Link>
                    </td>
                    <td className="num py-1.5">{d(i.invoiceDate)}</td>
                    <td className="num py-1.5 text-right">{i.totalText}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="py-6 text-sm text-muted">No paid invoices in the last 12 months.</p>
          )}
        </TabsContent>

        <TabsContent value="estimates" className="mt-3">
          {view.estimates.length ? (
            <table className="w-full text-sm" aria-label="Estimates">
              <thead>
                <tr className="border-b border-border text-left text-xs uppercase tracking-wide text-subtle">
                  <th className="py-1.5">Estimate</th>
                  <th className="py-1.5">Date</th>
                  <th className="py-1.5">Valid until</th>
                  <th className="py-1.5">Status</th>
                  <th className="py-1.5 text-right">Total</th>
                </tr>
              </thead>
              <tbody>
                {view.estimates.map((e) => (
                  <tr key={e.id} className="border-b border-border">
                    <td className="py-1.5">
                      <Link
                        to="/portal/$token/estimates/$estimateId"
                        params={{ token, estimateId: String(e.id) }}
                        className="font-medium text-primary hover:underline"
                      >
                        {e.estimateNumber}
                      </Link>
                    </td>
                    <td className="num py-1.5">{d(e.estimateDate)}</td>
                    <td className="num py-1.5">{d(e.expirationDate)}</td>
                    <td className="py-1.5">
                      {e.statusLabel}
                      {e.canRespond ? (
                        <span className="ml-1 text-xs text-muted">(awaiting your reply)</span>
                      ) : null}
                    </td>
                    <td className="num py-1.5 text-right">{e.totalText}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : (
            <p className="py-6 text-sm text-muted">No estimates waiting for you.</p>
          )}
        </TabsContent>

        <TabsContent value="statements" className="mt-3">
          <StatementTab token={token} />
        </TabsContent>
      </Tabs>
    </>
  );
}

function StatementTab({ token }: { token: string }) {
  const [range, setRange] = useState(() => defaultStatementRange(todayIso()));
  const error = statementRangeError(range.from, range.to);
  const href = `${portalBase(token)}/statement/pdf?from=${range.from}&to=${range.to}`;
  return (
    <div className="space-y-3 py-2">
      <p className="text-sm text-muted">Download a statement of your account for up to 24 months.</p>
      <div className="flex flex-wrap items-end gap-3">
        <div>
          <Label htmlFor="statement-from">From</Label>
          <Input
            id="statement-from"
            type="date"
            value={range.from}
            onChange={(e) => setRange({ ...range, from: e.target.value })}
          />
        </div>
        <div>
          <Label htmlFor="statement-to">To</Label>
          <Input
            id="statement-to"
            type="date"
            value={range.to}
            onChange={(e) => setRange({ ...range, to: e.target.value })}
          />
        </div>
        {error ? (
          <span className="inline-flex h-8 cursor-not-allowed items-center rounded-sm border border-border px-3 text-sm text-subtle">
            Download statement
          </span>
        ) : (
          <a
            href={href}
            target="_blank"
            rel="noopener noreferrer"
            className="inline-flex h-8 items-center rounded-sm bg-primary px-3 text-sm font-medium text-primary-fg hover:opacity-90"
          >
            Download statement
          </a>
        )}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-danger">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function BackToPortal({ token }: { token: string }) {
  return (
    <Link to="/portal/$token" params={{ token }} className="text-sm text-primary hover:underline">
      ‹ Back to your account
    </Link>
  );
}

/** An invoice opened from the portal; pays through the portal endpoints. */
export function PortalInvoicePage() {
  const { token, invoiceId } = useParams({ strict: false }) as { token: string; invoiceId: string };
  const base = `${portalBase(token)}/invoices/${encodeURIComponent(invoiceId)}`;
  // Opening one invoice counts as a view; the portal summary does not (M7e).
  useViewBeacon(`${base}/viewed`);
  return (
    <PublicFrame>
      <BackToPortal token={token} />
      <div className="mt-3">
        <PublicInvoiceView
          endpoints={{ view: base, pdf: `${base}/pdf`, pay: `${base}/pay` }}
          queryKey={['public-portal', token, 'invoice', invoiceId]}
        />
      </div>
    </PublicFrame>
  );
}

/** An estimate opened from the portal, with Accept / Decline. */
export function PortalEstimatePage() {
  const { token, estimateId } = useParams({ strict: false }) as { token: string; estimateId: string };
  return (
    <PublicFrame>
      <BackToPortal token={token} />
      <div className="mt-3">
        <PublicEstimateView
          baseUrl={`${portalBase(token)}/estimates/${encodeURIComponent(estimateId)}`}
          queryKey={['public-portal', token, 'estimate', estimateId]}
        />
      </div>
    </PublicFrame>
  );
}
