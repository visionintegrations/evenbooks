/**
 * P10a (ADR-0003 G30): one line in Settings → Advanced when the company has the classic branches or warehouses
 * feature on. Signed-in companies only; nothing for sample data or companies without them.
 */
import { useQuery } from '@tanstack/react-query';
import { Info } from 'lucide-react';
import { classicNotice, classicState } from '@/data/engine/classic-features';
import { request, type EnginePath } from '@/data/engine/http';
import { useSession } from '@/lib/auth/session';

export function ClassicFeaturesNotice() {
  const session = useSession();
  const state = useQuery({
    queryKey: ['classic-features'],
    queryFn: () => classicState((url) => request('GET', url as EnginePath)),
    enabled: session?.mode === 'api',
    staleTime: 5 * 60_000,
  });
  const text = state.data ? classicNotice(state.data) : null;
  if (!text) return null;
  return (
    <p role="note" className="flex items-center gap-2 border-b border-border px-5 py-3 text-sm">
      <Info className="size-4 shrink-0 text-info" aria-hidden />
      {text}
    </p>
  );
}
