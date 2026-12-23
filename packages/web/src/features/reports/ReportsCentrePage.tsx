import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ChevronDown, ChevronRight, Star } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ScheduleEmailButton } from '@/features/report-schedules';
import { Input } from '@/components/ui/input';
import { LoadError, Loading } from '@/components/ui/query-state';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { useToast } from '@/components/ui/toast';
import { q } from '@/data/queries';
import { ds } from '@/data/source';
import type { SavedReport } from '@/data/types';
import { useSession } from '@/lib/auth/session';
import { cn } from '@/lib/cn';
import { formatDate } from '@/lib/dates';
import { useLocalStorage } from '@/lib/use-local-storage';
import { byCategory, DEFAULT_FAVOURITES, reportDef, searchReports, type ReportDef } from './catalog';
import { PERIOD_PRESETS } from './periods';
import { parseReportSearch } from './viewer-search';
import { rbq } from '@/features/report-builder/queries';

/** Reports centre (spec 6.1/6.2): Standard reports by category with search and favourites, and Custom reports. */
export function ReportsCentrePage() {
  const session = useSession();
  const [favourites, setFavourites] = useLocalStorage<string[]>(
    `evenbooks.reports.favourites.${session?.userId ?? 'me'}.${session?.organizationId ?? 'org'}`,
    DEFAULT_FAVOURITES,
  );
  const [text, setText] = useState('');
  const toggleFavourite = (key: string) =>
    setFavourites(favourites.includes(key) ? favourites.filter((k) => k !== key) : [...favourites, key]);

  return (
    <div className="mx-auto max-w-5xl px-6 py-6">
      <div className="flex items-center justify-between">
        <h1 className="text-2xl font-semibold">Reports</h1>
        <Link to="/reports/schedules" className="ml-auto mr-4 text-sm text-primary hover:underline">
          Email schedules
        </Link>
        <Input
          type="search"
          placeholder="Search reports"
          aria-label="Search reports"
          className="w-72"
          value={text}
          onChange={(e) => setText(e.target.value)}
        />
      </div>
      <Tabs defaultValue="standard" className="mt-4">
        <TabsList>
          <TabsTrigger value="standard">Standard reports</TabsTrigger>
          <TabsTrigger value="custom">Custom reports</TabsTrigger>
        </TabsList>
        <TabsContent value="standard" className="mt-4">
          <StandardReports text={text} favourites={favourites} onToggle={toggleFavourite} />
        </TabsContent>
        <TabsContent value="custom" className="mt-4">
          <CustomReports text={text} />
        </TabsContent>
      </Tabs>
    </div>
  );
}

function StandardReports({
  text,
  favourites,
  onToggle,
}: {
  text: string;
  favourites: string[];
  onToggle: (key: string) => void;
}) {
  const [closed, setClosed] = useState<Set<string>>(new Set());
  const matches = searchReports(text);
  const favs = matches.filter((r) => favourites.includes(r.key));
  const groups = [...(favs.length ? [{ category: 'Favorites', reports: favs }] : []), ...byCategory(matches)];
  if (!groups.length) {
    return <p className="py-8 text-center text-sm text-muted">No reports match “{text}”.</p>;
  }
  const toggle = (c: string) =>
    setClosed((s) => {
      const n = new Set(s);
      if (n.has(c)) n.delete(c);
      else n.add(c);
      return n;
    });
  return (
    <div className="space-y-4">
      {groups.map(({ category, reports }) => {
        const isClosed = closed.has(category) && !text;
        return (
          <section key={category} className="rounded-lg border border-border bg-surface">
            <h2>
              <button
                type="button"
                onClick={() => toggle(category)}
                aria-expanded={!isClosed}
                className="flex w-full items-center gap-1 border-b border-border px-4 py-2.5 text-left font-semibold"
              >
                {isClosed ? <ChevronRight className="size-4" /> : <ChevronDown className="size-4" />}
                {category}
              </button>
            </h2>
            {isClosed ? null : (
              <ul className="grid grid-cols-1 gap-x-6 px-4 py-2 md:grid-cols-2">
                {reports.map((r) => (
                  <ReportItem key={r.key} r={r} favourite={favourites.includes(r.key)} onToggle={onToggle} />
                ))}
              </ul>
            )}
          </section>
        );
      })}
      {text ? null : (
        <section className="rounded-lg border border-border bg-surface">
          <h2 className="border-b border-border px-4 py-2.5 font-semibold">Moving from QuickBooks</h2>
          <ul className="px-4 py-2">
            <li className="py-2 text-sm">
              <Link to="/tie-out" className="text-primary hover:underline">
                Tie out to QuickBooks reports
              </Link>
            </li>
          </ul>
        </section>
      )}
    </div>
  );
}

function ReportItem({
  r,
  favourite,
  onToggle,
}: {
  r: ReportDef;
  favourite: boolean;
  onToggle: (k: string) => void;
}) {
  return (
    <li className="flex items-center justify-between border-b border-border py-2 text-sm last:border-0">
      {r.available ? (
        <Link to="/reports/$key" params={{ key: r.key }} className="text-primary hover:underline">
          {r.name}
        </Link>
      ) : (
        <span className="text-muted">
          {r.name} <span className="text-xs">(Not available yet)</span>
        </span>
      )}
      {r.available ? (
        <button
          type="button"
          onClick={() => onToggle(r.key)}
          aria-pressed={favourite}
          aria-label={favourite ? `Remove ${r.name} from favorites` : `Add ${r.name} to favorites`}
        >
          <Star className={cn('size-4', favourite ? 'fill-primary text-primary' : 'text-subtle')} />
        </button>
      ) : null}
    </li>
  );
}

function dateRangeLabel(options: Record<string, unknown>): string {
  const s = parseReportSearch(options);
  if (s.period && s.period !== 'custom')
    return PERIOD_PRESETS.find((p) => p.value === s.period)?.label ?? s.period;
  if (s.from || s.to) return [s.from ? formatDate(s.from) : '', s.to ? formatDate(s.to) : ''].join(' - ');
  return 'Default';
}

/** Numeric id of a saved builder report (engine ids are numbers, sample ids `sr<n>`). */
const builderId = (id: string) => Number(id.replace(/\D/g, ''));

/** Date range of a builder spec, in the shape `dateRangeLabel` reads. */
const specRange = (options: Record<string, unknown>): Record<string, unknown> => {
  const r = (options.spec as { dateRange?: { preset?: string; from?: string; to?: string } } | undefined)
    ?.dateRange;
  return r ? { period: r.preset, from: r.from, to: r.to } : {};
};

/** Custom reports tab: saved customizations and builder reports, with their group, plus "Create new report". */
function CustomReports({ text }: { text: string }) {
  return (
    <div className="space-y-3">
      <div className="flex justify-end">
        <Button readOnlyOk asChild variant="primary">
          <Link to="/reports/builder">Create new report</Link>
        </Button>
      </div>
      <CustomReportList text={text} />
    </div>
  );
}

function CustomReportList({ text }: { text: string }) {
  const saved = useQuery(q.savedReports());
  const groups = useQuery(rbq.groups());
  const groupName = new Map((groups.data ?? []).map((g) => [g.id, g.name]));
  const qc = useQueryClient();
  const toast = useToast();
  const remove = useMutation({
    mutationFn: (r: SavedReport) => ds().deleteReport(r.id),
    onSuccess: (_, r) => {
      void qc.invalidateQueries({ queryKey: ['reports', 'saved'] });
      toast(`${r.name} deleted.`);
    },
    onError: (e) => toast(e instanceof Error ? e.message : 'The report could not be deleted.'),
  });
  if (saved.isPending) return <Loading />;
  if (saved.isError) return <LoadError error={saved.error} onRetry={() => void saved.refetch()} />;
  const s = text.trim().toLowerCase();
  const rows = saved.data.filter((r) => !s || r.name.toLowerCase().includes(s));
  if (!rows.length) {
    return (
      <p className="py-8 text-center text-sm text-muted">
        {saved.data.length
          ? `No custom reports match “${text}”.`
          : 'No custom reports yet. Create a new report, or open a standard report, change it and save it.'}
      </p>
    );
  }
  return (
    <table className="w-full rounded-lg border border-border bg-surface text-sm">
      <thead>
        <tr className="border-b border-border text-left text-xs uppercase text-muted">
          <th className="px-4 py-2">Name</th>
          <th className="px-4 py-2">Report</th>
          <th className="px-4 py-2">Group</th>
          <th className="px-4 py-2">Date range</th>
          <th className="px-4 py-2">Created</th>
          <th className="px-4 py-2 text-right">Action</th>
        </tr>
      </thead>
      <tbody>
        {rows.map((r) => {
          const def = reportDef(r.reportType);
          const builder = r.reportType === 'custom';
          const runnable = Boolean(def?.available);
          const gid = r.groupId ?? (r.options.groupId as number | null | undefined) ?? null;
          const shared = r.shared ?? (r.options.shared as boolean | undefined) ?? true;
          return (
            <tr key={r.id} className="border-b border-border last:border-0">
              <td className="px-4 py-2">
                {builder ? (
                  <Link
                    to="/reports/builder"
                    search={{ id: builderId(r.id) }}
                    className="text-primary hover:underline"
                  >
                    {r.name}
                  </Link>
                ) : runnable ? (
                  <Link
                    to="/reports/$key"
                    params={{ key: r.reportType }}
                    search={{ ...parseReportSearch(r.options), saved: r.id }}
                    className="text-primary hover:underline"
                  >
                    {r.name}
                  </Link>
                ) : (
                  r.name
                )}
              </td>
              <td className="px-4 py-2">
                {builder ? 'Custom report' : (def?.name ?? `${r.reportType} (not available)`)}
                {shared ? null : <span className="ml-2 text-xs text-muted">(only me)</span>}
              </td>
              <td className="px-4 py-2">{gid ? (groupName.get(Number(gid)) ?? '') : ''}</td>
              <td className="px-4 py-2">{dateRangeLabel(builder ? specRange(r.options) : r.options)}</td>
              <td className="px-4 py-2">{r.createdAt ? formatDate(r.createdAt.slice(0, 10)) : ''}</td>
              <td className="px-4 py-2 text-right">
                <ScheduleEmailButton
                  reportKey={r.reportType}
                  savedId={r.id}
                  variant="link"
                  size="sm"
                  label="Set email schedule"
                />{' '}
                <Button
                  variant="link"
                  size="sm"
                  disabled={remove.isPending}
                  onClick={() => {
                    if (window.confirm(`Delete ${r.name}?`)) remove.mutate(r);
                  }}
                >
                  Delete
                </Button>
              </td>
            </tr>
          );
        })}
      </tbody>
    </table>
  );
}
