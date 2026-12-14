import { useCallback } from 'react';
import { useNavigate } from '@tanstack/react-router';
import type { TxnRow } from './transaction-filters';

/** Opens a transaction row: its form, or the contact page for types with no edit form yet. */
export function useOpenTxn() {
  const navigate = useNavigate();
  return useCallback(
    (r: TxnRow) => {
      const params = { id: r.link.id };
      switch (r.link.to) {
        case '/invoices/$id':
          return void navigate({ to: '/invoices/$id', params });
        case '/expenses/$id':
          return void navigate({ to: '/expenses/$id', params });
        case '/bills/$id':
          return void navigate({ to: '/bills/$id', params });
        case '/purchase-orders/$id':
          return void navigate({ to: '/purchase-orders/$id', params });
        case '/customers/$id':
          return void navigate({ to: '/customers/$id', params });
        case '/vendors/$id':
          return void navigate({ to: '/vendors/$id', params });
        case '/payments/$id':
          return void navigate({ to: '/payments/$id', params });
        case '/sales-receipts/$id':
          return void navigate({ to: '/sales-receipts/$id', params });
        case '/refund-receipts/$id':
          return void navigate({ to: '/refund-receipts/$id', params });
        case '/credit-memos/$id':
          return void navigate({ to: '/credit-memos/$id', params });
        case '/vendor-credits/$id':
          return void navigate({ to: '/vendor-credits/$id', params });
        case '/bill-payments/$id':
          return void navigate({ to: '/bill-payments/$id', params });
      }
    },
    [navigate],
  );
}
