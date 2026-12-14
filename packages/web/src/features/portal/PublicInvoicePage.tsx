/** The shared invoice link (`/invoice/$token`): public, no session, no app shell. */
import { useParams } from '@tanstack/react-router';
import { PublicFrame } from './public-layout';
import { PublicInvoiceView } from './PublicInvoiceView';
import { useViewBeacon } from './use-view-beacon';

export const invoiceLinkEndpoints = (token: string) => {
  const base = `/api/ob/public/invoices/${encodeURIComponent(token)}`;
  return { view: base, pdf: `${base}/pdf`, pay: `${base}/pay`, viewed: `${base}/viewed` };
};

export function PublicInvoicePage() {
  const { token } = useParams({ strict: false }) as { token: string };
  const endpoints = invoiceLinkEndpoints(token);
  // Here and on the portal's invoice page, not in the shared view: the portal summary is not a view (M7e).
  useViewBeacon(endpoints.viewed);
  return (
    <PublicFrame>
      <PublicInvoiceView endpoints={endpoints} queryKey={['public-invoice', token]} />
    </PublicFrame>
  );
}
