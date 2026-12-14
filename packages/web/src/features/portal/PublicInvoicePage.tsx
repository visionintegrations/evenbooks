/** The shared invoice link (`/invoice/$token`): public, no session, no app shell. */
import { useParams } from '@tanstack/react-router';
import { PublicFrame } from './public-layout';
import { PublicInvoiceView } from './PublicInvoiceView';

export const invoiceLinkEndpoints = (token: string) => {
  const base = `/api/ob/public/invoices/${encodeURIComponent(token)}`;
  return { view: base, pdf: `${base}/pdf`, pay: `${base}/pay` };
};

export function PublicInvoicePage() {
  const { token } = useParams({ strict: false }) as { token: string };
  return (
    <PublicFrame>
      <PublicInvoiceView endpoints={invoiceLinkEndpoints(token)} queryKey={['public-invoice', token]} />
    </PublicFrame>
  );
}
