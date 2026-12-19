import { useAppName } from '@/lib/app-name';
import { Dialog, SheetContent } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { useRouterState } from '@tanstack/react-router';
import { useShell } from './shell-state';
import { AppName } from '@/components/brand/AppName';

const ARTICLES: Record<string, string[]> = {
  '/banking': [
    'Categorize or match a downloaded transaction',
    'Create a bank rule from a transaction',
    'Undo an accepted transaction',
  ],
  '/invoices/new': ['Create and send an invoice', 'Set up payment terms', 'Add sales tax to an invoice'],
  '/customers': ['Add or import customers', 'Send customer statements'],
  '/reports/profit-and-loss': ['Customize a report', 'Cash vs. accrual basis', 'Save a customized report'],
};

/** Help panel: contextual articles for the current route + the "Coming from QuickBooks" guide. */
export function HelpPanel() {
  const appName = useAppName();
  const { helpOpen, setHelpOpen } = useShell();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const articles = ARTICLES[pathname] ?? [`Getting started with ${appName}`];
  return (
    <Dialog open={helpOpen} onOpenChange={setHelpOpen}>
      <SheetContent title="Help">
        <div className="space-y-5 p-4">
          <Input type="search" placeholder="Search help" aria-label="Search help" />
          <section>
            <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-subtle">For this page</h3>
            <ul className="space-y-1.5 text-sm">
              {articles.map((a) => (
                <li key={a}>
                  <span className="text-primary">{a}</span>
                </li>
              ))}
            </ul>
          </section>
          <section className="rounded-md border border-border bg-surface-2 p-3 text-sm">
            <p className="font-semibold">Coming from QuickBooks?</p>
            <p className="mt-1 text-muted">
              <AppName /> keeps the menus, forms and report names you already know. The guide maps every
              screen.
            </p>
          </section>
          <p className="text-xs text-subtle">Help articles are placeholders in this preview.</p>
        </div>
      </SheetContent>
    </Dialog>
  );
}
