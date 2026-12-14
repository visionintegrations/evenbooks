import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import { RouterProvider } from '@tanstack/react-router';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ShortcutProvider } from '@/lib/shortcuts/provider';
import { ToastProvider } from '@/components/ui/toast';
import { subscribeSession } from '@/lib/auth/session';
import { resetCapabilities } from '@/data/engine/capabilities';
import { resetSalesTaxAbilities } from '@/data/engine/sales-tax';
import { resetDetailTypes } from '@/data/engine/accounts';
import { resetDimensions } from '@/data/engine/dimensions';
import { router } from './router';
import './styles/index.css';

const queryClient = new QueryClient({
  defaultOptions: { queries: { refetchOnWindowFocus: false, retry: 1 } },
});

// A different session means a different company (or sample data): drop everything cached for the old one.
subscribeSession(() => {
  resetCapabilities();
  resetSalesTaxAbilities();
  resetDetailTypes();
  resetDimensions();
  queryClient.clear();
});

createRoot(document.getElementById('root')!).render(
  <StrictMode>
    <QueryClientProvider client={queryClient}>
      <ShortcutProvider>
        <ToastProvider>
          <RouterProvider router={router} />
        </ToastProvider>
      </ShortcutProvider>
    </QueryClientProvider>
  </StrictMode>,
);
