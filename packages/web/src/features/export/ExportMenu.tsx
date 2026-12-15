import { Download } from 'lucide-react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { buttonVariants } from '@/components/ui/button';
import { useIsSampleData } from '@/data/use-sample-data';
import { useCan } from '@/lib/permissions';
import { canExport, exportTarget } from './export-model';
import { SAMPLE_EXPORT_NOTE, useExport } from './ExportPage';

/** List-page toolbar Export menu (CSV / Excel) for one engine resource. Hidden when the role can't view it. */
export function ExportMenu({ resource }: { resource: string }) {
  const t = exportTarget(resource);
  const can = useCan();
  const sample = useIsSampleData();
  const { busy, run } = useExport();
  if (!sample && !canExport(can, t)) return null;
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        className={buttonVariants({ variant: 'secondary' })}
        aria-label={`Export ${t.label}`}
        title={sample ? SAMPLE_EXPORT_NOTE : `Export ${t.label}`}
        disabled={sample || busy !== null}
      >
        <Download />
        {busy ? 'Exporting…' : 'Export'}
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end">
        <DropdownMenuItem onSelect={() => void run(t, 'csv')}>Export to CSV</DropdownMenuItem>
        <DropdownMenuItem onSelect={() => void run(t, 'xlsx')}>Export to Excel</DropdownMenuItem>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
